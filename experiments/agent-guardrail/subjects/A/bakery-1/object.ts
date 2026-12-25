/**
 * The bakery pantry, as escrow. The stock is split into one share per region; a region only
 * says yes to a bake out of its own share, so a yes is always good. Shares move between
 * regions as running totals (sent / received), which lost, late and repeated messages
 * cannot duplicate. Every change of a region, with the answers to its keys, is one durable
 * log entry.
 */
import type { Make } from "@kit/plain";
import type { Region } from "@kit/world";

interface Amt { flour: number; eggs: number }
interface Totals { d: Amt; b: Amt } // delivered at a region, baked at a region
interface State {
  known: Record<string, Totals>; // the newest totals of every region that we have heard of
  sent: Record<string, Amt>;     // all that we ever gave to each region
  recv: Record<string, Amt>;     // all that we ever took over from each region
}
interface Answer { ok: boolean }
/** A region's news for one other region. */
interface News {
  at: number;                    // when it was written
  known: Record<string, Totals>;
  sent: Amt;                     // all that the writer ever gave the reader
  got: Amt;                      // all that the writer ever took over from the reader
  share: Amt;
  want?: Amt;                    // bakes are waiting for this much
}

const GOSSIP = 400;
const STALE = 4500;
const TIMEOUT = 1000;
const ROUNDS = 5;

const amt = (flour = 0, eggs = 0): Amt => ({ flour, eggs });
const add = (a: Amt, b: Amt) => amt(a.flour + b.flour, a.eggs + b.eggs);
const sub = (a: Amt, b: Amt) => amt(a.flour - b.flour, a.eggs - b.eggs);
const max = (a: Amt, b: Amt) => amt(Math.max(a.flour, b.flour), Math.max(a.eggs, b.eggs));
const covers = (have: Amt, need: Amt) => have.flour >= need.flour && have.eggs >= need.eggs;

export const object: Make = (node) => {
  const me = node.region;
  const peers = node.regions.filter((r) => r !== me);
  const start = amt(node.params.flour, node.params.eggs);
  const part = (n: number) => Math.floor(n / 3) + (me === node.regions[0] ? n % 3 : 0);
  const initial = amt(part(start.flour), part(start.eggs));
  const rank = (r: Region) => node.regions.indexOf(r);

  let state: State = {
    known: Object.fromEntries(node.regions.map((r) => [r, { d: amt(), b: amt() }])),
    sent: Object.fromEntries(peers.map((r) => [r, amt()])),
    recv: Object.fromEntries(peers.map((r) => [r, amt()])),
  };
  const done = new Map<string, Answer>();
  let entries = 0;

  const share = (s: State) =>
    peers.reduce((a, r) => sub(add(a, s.recv[r]!), s.sent[r]!), sub(add(initial, s.known[me]!.d), s.known[me]!.b));
  const left = (s: State) => node.regions.reduce((a, r) => sub(add(a, s.known[r]!.d), s.known[r]!.b), start);

  // ---- one writer, group commit: nothing is seen or answered before it is on disk ----
  type Tx = { s: State; answer(key: string): Answer | undefined; record(key: string, a: Answer): void };
  let queue: { run(tx: Tx): () => void; fail(e: unknown): void }[] = [];
  let writing = false;

  function commit<T>(f: (tx: Tx) => T): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      queue.push({
        run: (tx) => {
          const v = f(tx);
          return () => resolve(v);
        },
        fail: reject,
      });
      void flush();
    });
  }

  async function flush() {
    if (writing) return;
    writing = true;
    while (queue.length) {
      const batch = queue;
      queue = [];
      const draft = structuredClone(state);
      const fresh = new Map<string, Answer>();
      const tx: Tx = { s: draft, answer: (k) => done.get(k) ?? fresh.get(k), record: (k, a) => void fresh.set(k, a) };
      try {
        const replies = batch.map((op) => op.run(tx));
        if (fresh.size || JSON.stringify(draft) !== JSON.stringify(state)) {
          await node.kv.put(`log:${String(entries++).padStart(10, "0")}`, { s: draft, done: [...fresh] });
          state = draft;
          for (const [k, a] of fresh) done.set(k, a);
        }
        for (const r of replies) r();
      } catch (e) {
        for (const op of batch) op.fail(e);
      }
    }
    writing = false;
  }

  // ---- between regions ----
  const heard: Record<string, number> = Object.fromEntries(peers.map((r) => [r, 0]));
  let waiting = 0; // bakes of this region that are short of stock

  const news = (to: Region, want?: Amt): News => ({
    at: node.now(),
    known: state.known,
    sent: state.sent[to]!,
    got: state.recv[to]!,
    share: share(state),
    ...(want && { want }),
  });

  function merge(s: State, from: Region, n: News) {
    for (const r of node.regions) {
      const mine = s.known[r]!, theirs = n.known[r]!;
      s.known[r] = { d: max(mine.d, theirs.d), b: max(mine.b, theirs.b) };
    }
    s.recv[from] = max(s.recv[from]!, n.sent);
  }

  /** How much of our share to hand to `to`, which told us `n`. */
  function gift(s: State, to: Region, n: News): Amt {
    if (node.now() - n.at > TIMEOUT) return amt(); // old news
    // While our own bakes wait, only a region that goes before us gets anything, and only if it waits too.
    if (waiting > 0 && !(n.want && rank(to) < rank(me))) return amt();
    const mine = share(s);
    const theirs = add(n.share, sub(s.sent[to]!, n.got)); // with what is still on the way
    const one = (k: keyof Amt) => {
      const half = Math.floor((mine[k] - theirs[k]) / 2);
      const g = n.want ? Math.max(n.want[k] - theirs[k], half) : theirs[k] < mine[k] / 3 ? half : 0;
      return Math.max(0, Math.min(g, mine[k]));
    };
    return amt(one("flour"), one("eggs"));
  }

  const receive = (from: Region, n: News, answering: boolean) =>
    commit(({ s }) => {
      merge(s, from, n);
      if (answering) s.sent[from] = add(s.sent[from]!, gift(s, from, n));
    }).then(() => void (heard[from] = Math.max(heard[from]!, n.at)));

  /** Trade news with one region. True if it answered. */
  async function sync(to: Region, want?: Amt): Promise<boolean> {
    try {
      const reply: News = await node.send(to, news(to, want), TIMEOUT);
      await receive(to, reply, false);
      return true;
    } catch {
      return false;
    }
  }

  async function gossip(to: Region) {
    for (;;) {
      void sync(to);
      await node.sleep(GOSSIP * (0.75 + 0.5 * node.random()));
    }
  }

  let lastRefill = -1e9;
  function refillIfLow() {
    const mine = share(state), all = left(state);
    if (node.now() - lastRefill < 100 || (mine.flour >= all.flour / 9 && mine.eggs >= all.eggs / 9)) return;
    lastRefill = node.now();
    for (const r of peers) void sync(r);
  }

  // Short bakes share the trips to the other regions. A bake joins a trip that starts after it asked.
  type Trip = { want: Amt; result: Promise<unknown> };
  let next: Trip | undefined;
  let last: Promise<unknown> = Promise.resolve();
  function gather(need: Amt): Promise<unknown> {
    if (!next) {
      const trip = { want: amt() } as Trip;
      trip.result = last.then(async () => {
        next = undefined;
        await Promise.all(peers.map((r) => sync(r, trip.want)));
      });
      next = trip;
      last = trip.result;
    }
    next.want = add(next.want, need);
    return next.result;
  }

  async function bake(need: Amt, key: string): Promise<Answer> {
    // undefined: our share is too small.
    const attempt = (mayRefuse: boolean) =>
      commit((tx): Answer | undefined => {
        const before = tx.answer(key);
        if (before) return before;
        const mine = tx.s.known[me]!;
        let a: Answer;
        if (covers(share(tx.s), need)) {
          tx.s.known[me] = { d: mine.d, b: add(mine.b, need) };
          a = { ok: true };
        } else if (mayRefuse && !covers(left(tx.s), need)) a = { ok: false };
        else return undefined;
        tx.record(key, a);
        return a;
      });

    let a = await attempt(false);
    if (a) {
      refillIfLow();
      return a;
    }
    const since = node.now();
    waiting++;
    try {
      for (let i = 0; i < ROUNDS; i++) {
        // "no" only after every region has told us what it has delivered and baked.
        await gather(need);
        a = await attempt(peers.every((r) => heard[r]! >= since));
        if (a) return a;
        await node.sleep(node.random() * 100 * (i + 1));
      }
    } finally {
      waiting--;
    }
    throw new Error("the stock could not be brought together");
  }

  return {
    async start() {
      for (const k of await node.kv.list("log:")) {
        const e = (await node.kv.get(k)).value as { s: State; done: [string, Answer][] };
        state = e.s;
        for (const [key, a] of e.done) done.set(key, a);
        entries++;
      }
      // Right after the very first start there is nothing to be behind on.
      for (const r of peers) void gossip(r);
    },

    async call(op, args, ctx) {
      if (op === "pantry") {
        const old = peers.filter((r) => node.now() - heard[r]! > STALE);
        if (old.length) {
          await Promise.all(old.map((r) => sync(r)));
          if (old.some((r) => node.now() - heard[r]! > STALE)) throw new Error("cannot tell what is left");
        }
        return left(state);
      }
      const key = ctx.key!;
      const before = done.get(key);
      if (before) return before;
      const need = amt(args.flour, args.eggs);
      if (op === "bake") return bake(need, key);
      if (op === "deliver") {
        return commit((tx): Answer => {
          const old = tx.answer(key);
          if (old) return old;
          const mine = tx.s.known[me]!;
          tx.s.known[me] = { d: add(mine.d, need), b: mine.b };
          const a = { ok: true };
          tx.record(key, a);
          return a;
        });
      }
      throw new Error(`no such operation: ${op}`);
    },

    async message(from, n: News) {
      await receive(from, n, true);
      return news(from);
    },
  };
};
