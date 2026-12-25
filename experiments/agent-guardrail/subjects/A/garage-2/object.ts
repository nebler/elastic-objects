/**
 * Parking garage.
 *
 * Every free space is in exactly one region's share, or in one transfer between
 * two shares. A region lets cars in from its own share, and borrows when it runs
 * low. A pass belongs to the region that gave it out: only that region opens the
 * gate for it, and the space goes back into its share.
 *
 * A region's state is a log in its store, one record per change, so each change
 * is atomic. Memory is the replay of that log.
 */
import type { Make } from "@kit/plain";
import type { Region } from "@kit/world";

type Rec =
  | { t: "enter"; key: string; pass: string | null } // null: refused, garage full
  | { t: "leave"; pass: string; key: string }
  | { t: "give"; to: Region; seq: number; n: number }
  | { t: "take"; from: Region; seq: number; n: number; low: number }
  | { t: "ack"; seq: number };

interface Grant { seq: number; n: number; low: number }
/** `rises` counts the times that `free` went up. `pending`: spaces are on their way out of here. */
interface Status { free: number; rises: number; pending: boolean }
interface Gossip { inside: number; free: number; version: number; at: number }

const GOSSIP_MS = 400;
const STALE_MS = 4000;

export const object: Make<{ spaces: number }> = (node) => {
  const me = node.region;
  const peers = node.regions.filter((r) => r !== me);
  const spaces = node.params.spaces;
  const low = Math.max(1, Math.ceil(spaces / 6));

  // ---- state: only `apply` changes it ----
  const index = node.regions.indexOf(me);
  let free = Math.floor(spaces / 3) + (index < spaces % 3 ? 1 : 0);
  let version = 0; // records in the log
  let rises = 0;
  let nextSeq = 1;
  const answers = new Map<string, string | null>(); // enter key -> pass
  const inside = new Set<string>();
  const used = new Map<string, string>(); // pass -> key of the leave that used it
  const out = new Map<number, { to: Region; n: number }>(); // given, not yet acknowledged
  const got = new Map<Region, { low: number; seqs: Set<number> }>();

  const seen = (from: Region) => {
    let g = got.get(from);
    if (!g) got.set(from, (g = { low: 0, seqs: new Set() }));
    return g;
  };

  function apply(r: Rec) {
    version++;
    if (r.t === "enter") {
      answers.set(r.key, r.pass);
      if (r.pass !== null) (inside.add(r.pass), free--);
    } else if (r.t === "leave") {
      inside.delete(r.pass);
      used.set(r.pass, r.key);
      free++;
      rises++;
    } else if (r.t === "give") {
      out.set(r.seq, { to: r.to, n: r.n });
      free -= r.n;
      nextSeq = Math.max(nextSeq, r.seq + 1);
    } else if (r.t === "take") {
      const g = seen(r.from);
      g.seqs.add(r.seq);
      g.low = Math.max(g.low, r.low);
      for (const s of g.seqs) if (s < g.low) g.seqs.delete(s);
      free += r.n;
      rises++;
    } else out.delete(r.seq);
  }

  // One change at a time: decide, write, then apply.
  let tail: Promise<unknown> = Promise.resolve();
  function locked<T>(f: () => Promise<T>): Promise<T> {
    const p = tail.then(f);
    tail = p.catch(() => {});
    return p;
  }
  async function write(r: Rec) {
    await node.kv.put(`log/${String(version).padStart(10, "0")}`, r);
    apply(r);
  }

  // ---- moving spaces ----
  const status = (): Status => ({ free, rises, pending: out.size > 0 });

  const grantsFor = (to: Region): Grant[] => {
    const mine = [...out].filter(([, o]) => o.to === to);
    const lowest = Math.min(nextSeq, ...mine.map(([s]) => s));
    return mine.map(([seq, o]) => ({ seq, n: o.n, low: lowest }));
  };

  const receive = (from: Region, grants: Grant[]) =>
    locked(async () => {
      for (const g of grants) {
        const s = seen(from);
        if (g.seq >= s.low && !s.seqs.has(g.seq)) await write({ t: "take", from, ...g });
      }
    });

  const acknowledge = (seqs: number[]) =>
    locked(async () => {
      for (const seq of seqs) if (out.has(seq)) await write({ t: "ack", seq });
    });

  /** Receive what a peer sent and tell it so. */
  async function accept(from: Region, grants: Grant[]) {
    if (!grants.length) return;
    await receive(from, grants);
    void node.send(from, { t: "ack", seqs: grants.map((g) => g.seq) }).catch(() => {});
  }

  async function borrow(from: Region, urgent: boolean): Promise<Status> {
    const r: Status & { grants: Grant[] } = await node.send(from, { t: "borrow", have: free, urgent }, 1000);
    await accept(from, r.grants);
    return r;
  }

  let refilling = false;
  function refill() {
    if (refilling || free >= low) return;
    let best: Region | undefined;
    let most = free + 1;
    for (const [r, g] of known) if (g.free > most) (best = r), (most = g.free);
    if (!best) return;
    const from = best;
    refilling = true;
    void borrow(from, false)
      .then((s) => {
        const k = known.get(from);
        if (k) k.free = s.free;
      })
      .catch(() => {})
      .finally(() => {
        refilling = false;
      });
  }

  // ---- what we know about the others ----
  const known = new Map<Region, Gossip>();
  const gossip = (): Gossip => ({ inside: inside.size, free, version, at: node.now() });
  const learn = (from: Region, g: Gossip) => {
    const old = known.get(from);
    if (!old || g.version > old.version || (g.version === old.version && g.at > old.at)) known.set(from, g);
  };

  async function tick() {
    for (;;) {
      for (const to of peers) {
        void node.send(to, { t: "gossip", g: gossip() }, 1000).catch(() => {});
        const grants = grantsFor(to);
        if (grants.length)
          void node
            .send(to, { t: "grant", grants }, 1000)
            .then(() => acknowledge(grants.map((g) => g.seq)))
            .catch(() => {});
      }
      refill();
      await node.sleep(GOSSIP_MS);
    }
  }

  // ---- operations ----

  /** Let a car in from our own share, if there is a space. */
  const admit = (key: string): Promise<{ ok: true; pass: string } | { ok: false } | undefined> =>
    locked(async () => {
      if (!answers.has(key)) {
        if (free <= 0) return undefined;
        const nonce = Math.floor(node.random() * 2 ** 48).toString(36);
        await write({ t: "enter", key, pass: `${me}.${version}.${nonce}` });
      }
      const pass = answers.get(key)!;
      return pass === null ? { ok: false as const } : { ok: true as const, pass };
    });

  /** Ask both others for spaces. Returns when we have some, or when both have answered or failed. */
  function askAll(): Promise<(Status | undefined)[]> {
    const replies: (Status | undefined)[] = peers.map(() => undefined);
    return new Promise((done) => {
      let left = peers.length;
      peers.forEach((p, i) => {
        void borrow(p, true)
          .then((s) => {
            replies[i] = s;
          })
          .catch(() => {})
          .finally(() => {
            if (--left === 0 || free > 0) done(replies);
          });
      });
    });
  }

  const empty = (s: Status | undefined): s is Status => s !== undefined && s.free === 0 && !s.pending;

  async function enter(key: string) {
    for (let round = 0; round < 6; round++) {
      const answer = await admit(key);
      if (answer) {
        refill();
        return answer;
      }
      const risesBefore = rises;
      const first = await askAll();
      if (free > 0) continue;
      if (first.every(empty) && out.size === 0) {
        // Look again. If no share went up in between, then all of them were
        // empty at once, with nothing on the way: the garage was full.
        const second: (Status | undefined)[] = await Promise.all(
          peers.map((p) => node.send(p, { t: "status" }, 1000).catch(() => undefined)),
        );
        const full = second.every((s, i) => empty(s) && s.rises === first[i]!.rises);
        if (full) {
          const refused = await locked(async () => {
            if (answers.has(key)) return true;
            if (free !== 0 || out.size > 0 || rises !== risesBefore) return false;
            await write({ t: "enter", key, pass: null });
            return true;
          });
          if (refused) continue; // admit() reads the answer
        }
      }
      await node.sleep(20 + node.random() * 60 * (round + 1));
    }
    const answer = await admit(key);
    if (answer) return answer;
    throw new Error("cannot tell whether the garage is full");
  }

  /** Runs in the region that gave the pass out. */
  const open = (pass: string, key: string) =>
    locked(async () => {
      if (inside.has(pass)) await write({ t: "leave", pass, key });
      return { ok: used.get(pass) === key };
    });

  async function leave(pass: unknown, key: string) {
    if (typeof pass !== "string") return { ok: false };
    const home = node.regions.find((r) => pass.startsWith(`${r}.`));
    if (!home) return { ok: false };
    if (home === me) return open(pass, key);
    return node.send(home, { t: "leave", pass, key }, 1200);
  }

  async function freeSpaces() {
    await Promise.all(
      peers.map(async (p) => {
        const k = known.get(p);
        if (k && node.now() - k.at < STALE_MS) return;
        learn(p, await node.send(p, { t: "look" }, 1000));
      }),
    );
    let cars = inside.size;
    for (const p of peers) {
      const k = known.get(p)!;
      if (node.now() - k.at >= STALE_MS + 500) throw new Error(`no recent word from ${p}`);
      cars += k.inside;
    }
    return { spaces: Math.max(0, Math.min(spaces, spaces - cars)) };
  }

  return {
    async start() {
      for (const k of await node.kv.list("log/")) apply((await node.kv.get(k)).value as Rec);
      void tick();
    },

    async call(op, args, ctx) {
      if (op === "free") return freeSpaces();
      if (ctx.key === undefined) throw new Error("a key is needed");
      if (op === "enter") return enter(ctx.key);
      if (op === "leave") return leave(args?.pass, ctx.key);
      throw new Error(`unknown operation ${op}`);
    },

    async message(from, msg) {
      switch (msg.t) {
        case "gossip":
          learn(from, msg.g);
          return true;
        case "look":
          return gossip();
        case "status":
          return status();
        case "leave":
          return open(msg.pass, msg.key);
        case "grant":
          await receive(from, msg.grants);
          return true;
        case "ack":
          await acknowledge(msg.seqs);
          return true;
        case "borrow":
          return locked(async () => {
            const spare = free - msg.have;
            const n = msg.urgent ? (free > 0 ? Math.ceil(Math.max(1, spare) / 2) : 0) : Math.max(0, Math.floor(spare / 2));
            if (n > 0) await write({ t: "give", to: from, seq: nextSeq, n });
            return { ...status(), grants: grantsFor(from) };
          });
        default:
          throw new Error(`unknown message ${msg.t}`);
      }
    },
  };
};
