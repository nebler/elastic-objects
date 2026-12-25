/** What the reference solutions on the plain kit share. Each region owns one row under one key; only that region writes it. */
import type { CallContext, Make, Node, Program } from "@kit/plain";
import type { Region } from "@kit/world";

export const HOME: Region = "us-east";

export interface Ctl<S> {
  node: Node;
  /** The last known row of every region. This region's own row is exact, others may be behind or (after a crash) missing. */
  rows: Partial<Record<Region, S>>;
  mine(): S;
  /** One at a time: change a draft of this region's row and answer. Runs once per key; durable before it returns. */
  write<R>(key: string | undefined, f: (draft: S) => R): Promise<R>;
  /** Fetch the row of a region. Throws if it does not answer. */
  pull(r: Region): Promise<S>;
}
export interface Ops<S> {
  call(op: string, args: any, ctx: CallContext, c: Ctl<S>): Promise<any>;
  /** Messages of the solution itself. */
  message?(from: Region, m: any, c: Ctl<S>): Promise<any>;
}

export const rows = <S>(empty: (region: Region, params: any) => S, ops: Ops<S>): Make => (node) => {
  let own: { row: S; done: Record<string, any> };
  let queue: Promise<unknown> = Promise.resolve();
  const c: Ctl<S> = {
    node,
    rows: {},
    mine: () => own.row,
    write(key, f) {
      const p = queue.then(async () => {
        if (key !== undefined && Object.hasOwn(own.done, key)) return own.done[key];
        const next = structuredClone(own);
        const answer = f(next.row);
        if (key !== undefined) next.done[key] = answer;
        await node.kv.put("own", next);
        own = next;
        c.rows[node.region] = own.row;
        return answer;
      });
      queue = p.catch(() => {});
      return p;
    },
    async pull(r) {
      if (r === node.region) return own.row;
      return (c.rows[r] = await node.send(r, { pull: true }, 1000));
    },
  };
  const others = node.regions.filter((r) => r !== node.region);
  const program: Program = {
    async start() {
      own = (await node.kv.get("own")).value ?? { row: empty(node.region, node.params), done: {} };
      c.rows[node.region] = own.row;
      for (const r of others) void (async () => { for (;;) { await c.pull(r).catch(() => {}); await node.sleep(500); } })();
    },
    call: (op, args, ctx) => ops.call(op, args, ctx, c),
    message: async (from, m) => (m.pull ? own.row : ops.message!(from, m, c)),
  };
  return program;
};

/** Everything is decided in one region; the others keep a copy for reads. */
export const central = <S>(empty: (params: any) => S, writes: Record<string, (s: S, args: any, now: number) => any>, reads: Record<string, (s: S, args: any) => any>, exact: Record<string, (s: S, args: any) => any> = {}): Make => {
  const run = (op: string, args: any, key: string | undefined, c: Ctl<S>) => (exact[op] ? Promise.resolve(exact[op]!(c.mine(), args)) : c.write(key, (s) => writes[op]!(s, args, c.node.now())));
  return rows<S>((_, p) => empty(p), {
    async call(op, args, ctx, c) {
      if (reads[op]) return reads[op]!(c.rows[HOME] ?? (await c.pull(HOME)), args);
      return c.node.region === HOME ? run(op, args, ctx.key, c) : c.node.send(HOME, { op, args, key: ctx.key }, 3000);
    },
    message: (_, m, c) => run(m.op, m.args, m.key, c),
  });
};

/** A bounded amount, split between regions. `given` counts units ever handed to each region; only the giver writes it. */
export interface Share { start: number; put: number; taken: number; given: Partial<Record<Region, number>> }
export const share = (region: Region, total: number): Share => ({ start: Math.floor(total / 3) + (region === HOME ? total % 3 : 0), put: 0, taken: 0, given: {} });
export const here = (s: Share, region: Region, incoming: (Share | undefined)[]) => s.start + s.put - s.taken - Object.values(s.given).reduce((a, b) => a + b!, 0) + incoming.reduce((a, r) => a + (r?.given[region] ?? 0), 0);
export const total = (all: Share[]) => all.reduce((n, s) => n + s.start + s.put - s.taken, 0);

/** Take amounts of several shares at once, asking the other regions when this one runs short. */
export async function take<S extends Record<string, any>>(c: Ctl<S>, key: string | undefined, want: Record<string, number>, yes: (draft: S) => any, no: any): Promise<any> {
  const { node } = c;
  const others = node.regions.filter((r) => r !== node.region);
  const short = (s: S) => Object.keys(want).filter((k) => want[k]! > here(s[k], node.region, others.map((r) => c.rows[r]?.[k])));
  const again = Symbol("again");
  let everybodyIsOut = false;
  for (let i = 0; i < 6; i++) {
    let answer: any = again;
    // A symbol cannot be stored, so look first and write only what is final.
    const lacking = short(c.mine());
    if (!lacking.length || everybodyIsOut) {
      try {
        return await c.write(key, (s) => {
          if (short(s).length) { if (everybodyIsOut) return no; throw again; }
          for (const k of Object.keys(want)) (s as any)[k].taken += want[k]!;
          return yes(s);
        });
      } catch (e) {
        if (e !== again) throw e;
        continue;
      }
    }
    everybodyIsOut = true;
    for (const r of others) {
      const need = Object.fromEntries(short(c.mine()).map((k) => [k, want[k]! - here(c.mine()[k], node.region, others.map((x) => c.rows[x]?.[k]))]));
      if (!Object.keys(need).length) { everybodyIsOut = false; break; }
      c.rows[r] = await node.send(r, { need }, 1500); // no answer: throw, and the caller tries again
    }
    if (!short(c.mine()).length) everybodyIsOut = false;
  }
  throw new Error("busy");
}
/** The other side of `take`: give what is asked, and up to half of the rest. */
export async function give<S extends Record<string, any>>(c: Ctl<S>, to: Region, need: Record<string, number>) {
  const others = c.node.regions.filter((r) => r !== c.node.region);
  await c.write(undefined, (s) => {
    for (const [k, n] of Object.entries(need)) {
      const have = Math.max(0, here(s[k], c.node.region, others.map((r) => c.rows[r]?.[k])));
      (s as any)[k].given[to] = (s[k].given[to] ?? 0) + Math.min(have, Math.max(n, Math.floor(have / 2)));
    }
  });
  return c.mine();
}
export const known = <S>(c: Ctl<S>): S[] => {
  const all = c.node.regions.map((r) => c.rows[r]);
  if (all.some((r) => !r)) throw new Error("not in step yet");
  return all as S[];
};
