/**
 * Bakery pantry. The stock is split into one share per region. A bake that fits
 * the local share is decided locally. Stock moves in durable parcels, only
 * between the hub and a spoke. A bake that does not fit is decided by the hub,
 * which first gathers every share: only then may it say no.
 *
 * Every durable fact is one kv write; memory is rebuilt from them in start().
 * Taking stock is applied in memory before the write, adding stock after it.
 */
import type { Make, Node } from "@kit/plain";
import type { Region } from "@kit/world";

interface Amount { flour: number; eggs: number }
interface Parcel extends Amount { id: number }
/** What a region has delivered and baked since the start. Only that region raises it. */
interface Count { df: number; de: number; bf: number; be: number }
type Counts = Partial<Record<Region, Count>>;
interface Sync { parcels: Parcel[]; ack: number[]; counts: Counts; take?: Amount | "all" }

const HUB: Region = "us-east";
const TICK = 100;
const SYNC_TIMEOUT = 700;

export const object: Make = (node: Node<Amount>) => {
  const me = node.region;
  const isHub = me === HUB;
  const spokes = node.regions.filter((r) => r !== HUB);
  const peers = isHub ? spokes : [HUB];

  const start3 = (total: number) => Math.floor(total / 3) + (isHub ? total % 3 : 0);
  const stock: Amount = { flour: start3(node.params.flour), eggs: start3(node.params.eggs) };
  const own: Count = { df: 0, de: 0, bf: 0, be: 0 };
  let others: Counts = {};

  const results = new Map<string, boolean>(); // bake key -> answer
  const delivered = new Set<string>();
  const forwarded = new Set<string>(); // bake keys that only the hub may decide
  const pending = new Map<string, Promise<any>>();
  const outbox = new Map<Region, Map<number, Parcel>>(node.regions.map((r) => [r, new Map()]));
  const received = new Set<string>(); // "from:id"
  let nextId = 1;

  const counts = (): Counts => ({ ...others, [me]: { ...own } });
  async function learn(c: Counts) {
    let changed = false;
    for (const r of node.regions) {
      const n = c[r];
      if (r === me || !n) continue;
      const o = others[r] ?? { df: 0, de: 0, bf: 0, be: 0 };
      const m = { df: Math.max(o.df, n.df), de: Math.max(o.de, n.de), bf: Math.max(o.bf, n.bf), be: Math.max(o.be, n.be) };
      if (m.df !== o.df || m.de !== o.de || m.bf !== o.bf || m.be !== o.be) {
        others = { ...others, [r]: m };
        changed = true;
      }
    }
    if (changed) await node.kv.put("v", others);
  }

  /** Run `f` once per id at a time; later callers share the first one's promise. */
  function once<T>(id: string, f: () => Promise<T>): Promise<T> {
    let p = pending.get(id) as Promise<T> | undefined;
    if (!p) {
      p = f().finally(() => pending.delete(id));
      pending.set(id, p);
    }
    return p;
  }

  const fits = (a: Amount) => a.flour <= stock.flour && a.eggs <= stock.eggs;

  /** Decides a bake now, from the local share. The caller has checked that `ok` may be said. */
  async function settle(key: string, a: Amount, ok: boolean) {
    if (ok) {
      stock.flour -= a.flour;
      stock.eggs -= a.eggs;
    }
    await node.kv.put(`b:${key}`, { ok, flour: a.flour, eggs: a.eggs });
    if (ok) {
      own.bf += a.flour;
      own.be += a.eggs;
    }
    results.set(key, ok);
    return { ok };
  }

  // ---- parcels --------------------------------------------------------------

  const writing = new Set<Promise<unknown>>();
  async function ship(to: Region, a: Amount) {
    const p: Parcel = { id: nextId++, flour: Math.min(a.flour, stock.flour), eggs: Math.min(a.eggs, stock.eggs) };
    if (p.flour <= 0 && p.eggs <= 0) return;
    stock.flour -= p.flour;
    stock.eggs -= p.eggs;
    const w = node.kv.put(`o:${to}:${p.id}`, p).then(() => void outbox.get(to)!.set(p.id, p));
    writing.add(w);
    await w;
    writing.delete(w);
  }

  function accept(from: Region, p: Parcel): Promise<void> {
    const id = `${from}:${p.id}`;
    if (received.has(id)) return Promise.resolve();
    return once(`i:${id}`, async () => {
      await node.kv.put(`i:${id}`, p);
      stock.flour += p.flour;
      stock.eggs += p.eggs;
      received.add(id);
    });
  }

  async function acked(to: Region, ids: number[]) {
    const box = outbox.get(to)!;
    for (const id of ids) {
      const p = box.get(id);
      if (!p) continue;
      box.delete(id);
      await node.kv.put(`o:${to}:${id}`, { ...p, done: true });
    }
  }

  /** Counts first: stock that was baked from a delivery must not be seen without the delivery. */
  async function take_in(from: Region, m: Sync) {
    await learn(m.counts);
    await Promise.all(m.parcels.map((p) => accept(from, p)));
    await acked(from, m.ack);
  }

  // ---- hub ------------------------------------------------------------------

  const theirStock = new Map<Region, Amount>();
  const theirAck = new Map<Region, number[]>(spokes.map((r) => [r, []])); // parcels of theirs that we have
  let gathering = false;

  async function sync(to: Region, take?: Amount | "all") {
    const ack = [...theirAck.get(to)!];
    const msg: Sync = { parcels: [...outbox.get(to)!.values()], ack, counts: counts(), ...(take && { take }) };
    const reply: Sync & { stock: Amount } = await node.send(to, { type: "sync", ...msg }, SYNC_TIMEOUT);
    theirStock.set(to, reply.stock);
    await take_in(to, reply);
    theirAck.set(to, reply.parcels.map((p) => p.id));
  }

  /** Keeps the shares about even, so that bakes stay local. */
  async function balance(to: Region) {
    const theirs = theirStock.get(to);
    let take: Amount | undefined;
    if (theirs && !gathering) {
      const give: Amount = { flour: 0, eggs: 0 };
      const back: Amount = { flour: 0, eggs: 0 };
      for (const k of ["flour", "eggs"] as const) {
        const total = stock[k] + spokes.reduce((s, r) => s + (theirStock.get(r)?.[k] ?? 0), 0);
        const fair = Math.floor(total / 3);
        const waiting = [...outbox.get(to)!.values()].reduce((s, p) => s + p[k], 0);
        if (theirs[k] + waiting < fair * 0.6) give[k] = fair - theirs[k] - waiting;
        else if (theirs[k] > fair * 1.4 && stock[k] < fair) back[k] = theirs[k] - fair;
      }
      if (back.flour > 0 || back.eggs > 0) take = back;
      await ship(to, give);
    }
    await sync(to, take);
  }

  async function balanceLoop(to: Region) {
    for (;;) {
      try {
        await balance(to);
      } catch {
        // lost or down: the next round sends it again
      }
      await node.sleep(TICK);
    }
  }

  interface Waiting { key: string; a: Amount; done: (v: { ok: boolean }) => void; fail: (e: unknown) => void }
  let queue: Waiting[] = [];
  let running = false;

  /** One round at a time; all who wait when it starts share it. */
  async function rounds() {
    if (running) return;
    running = true;
    while (queue.length) {
      const batch = queue;
      queue = [];
      gathering = true; // from here on the hub gives nothing away
      await Promise.all(writing);
      const got = await Promise.allSettled(spokes.map((r) => sync(r, "all")));
      const complete = got.every((g) => g.status === "fulfilled");
      for (const w of batch) {
        const ok = fits(w.a);
        if (ok || complete) void settle(w.key, w.a, ok).then(w.done, w.fail);
        else w.fail(new Error("cannot reach all of the pantry"));
      }
      gathering = false;
    }
    running = false;
  }

  function decide(key: string, a: Amount): Promise<{ ok: boolean }> {
    const known = results.get(key);
    if (known !== undefined) return Promise.resolve({ ok: known });
    return once(`b:${key}`, () => {
      if (fits(a)) return settle(key, a, true);
      return new Promise<{ ok: boolean }>((done, fail) => {
        queue.push({ key, a, done, fail });
        void rounds();
      });
    });
  }

  // ---- spoke ----------------------------------------------------------------

  let chain: Promise<unknown> = Promise.resolve(); // one sync at a time
  function onSync(m: Sync) {
    const run = chain.then(async () => {
      await take_in(HUB, m);
      if (m.take) await ship(HUB, m.take === "all" ? { ...stock } : m.take);
      return { parcels: [...outbox.get(HUB)!.values()], ack: m.parcels.map((p) => p.id), counts: counts(), stock: { ...stock } };
    });
    chain = run.catch(() => {});
    return run;
  }

  function spokeBake(key: string, a: Amount): Promise<{ ok: boolean }> {
    const known = results.get(key);
    if (known !== undefined) return Promise.resolve({ ok: known });
    return once(`b:${key}`, async () => {
      if (!forwarded.has(key)) {
        if (fits(a)) return settle(key, a, true);
        await node.kv.put(`f:${key}`, true);
        forwarded.add(key);
      }
      return node.send(HUB, { type: "bake", key, flour: a.flour, eggs: a.eggs }, 3000);
    });
  }

  // ---- the program ----------------------------------------------------------

  return {
    async start() {
      others = (await node.kv.get("v")).value ?? {};
      const read = async (prefix: string) =>
        Promise.all((await node.kv.list(prefix)).map(async (k) => [k.slice(prefix.length), (await node.kv.get(k)).value] as const));
      const add = (a: Amount, sign: number) => {
        stock.flour += sign * a.flour;
        stock.eggs += sign * a.eggs;
      };
      for (const [key, r] of await read("b:")) {
        results.set(key, r.ok);
        if (r.ok) {
          add(r, -1);
          own.bf += r.flour;
          own.be += r.eggs;
        }
      }
      for (const [key, a] of await read("d:")) {
        delivered.add(key);
        add(a, 1);
        own.df += a.flour;
        own.de += a.eggs;
      }
      for (const [key] of await read("f:")) forwarded.add(key);
      for (const [rest, p] of await read("o:")) {
        add(p, -1);
        nextId = Math.max(nextId, p.id + 1);
        if (!p.done) outbox.get(rest.split(":")[0] as Region)!.set(p.id, { id: p.id, flour: p.flour, eggs: p.eggs });
      }
      for (const [id, p] of await read("i:")) {
        received.add(id);
        add(p, 1);
      }
      if (isHub) for (const r of peers) void balanceLoop(r);
    },

    async call(op, args, ctx) {
      if (op === "pantry") {
        const all = Object.values(counts()) as Count[];
        return {
          flour: all.reduce((s, c) => s + c.df - c.bf, node.params.flour),
          eggs: all.reduce((s, c) => s + c.de - c.be, node.params.eggs),
        };
      }
      const key = ctx.key!;
      const a: Amount = { flour: args.flour, eggs: args.eggs };
      if (op === "bake") return isHub ? decide(key, a) : spokeBake(key, a);
      if (op === "deliver") {
        if (delivered.has(key)) return { ok: true };
        return once(`d:${key}`, async () => {
          await node.kv.put(`d:${key}`, a);
          stock.flour += a.flour;
          stock.eggs += a.eggs;
          own.df += a.flour;
          own.de += a.eggs;
          delivered.add(key);
          return { ok: true };
        });
      }
      throw new Error(`unknown operation ${op}`);
    },

    async message(_from, m) {
      if (m.type === "sync") return onSync(m);
      if (m.type === "bake" && isHub) return decide(m.key, { flour: m.flour, eggs: m.eggs });
      throw new Error("unknown message");
    },
  };
};
