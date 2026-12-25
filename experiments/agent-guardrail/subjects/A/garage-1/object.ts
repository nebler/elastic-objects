/**
 * Parking garage. The free spaces are split among the regions; a region lets a
 * car in from its own share without asking anyone. A pass belongs to the region
 * that issued it, and only that region decides whether it has been used.
 * Spaces move between regions by numbered transfers that are applied once.
 *
 * All durable state of a region is one kv value, so every change is atomic.
 */
import type { Make, Node } from "@kit/plain";
import type { Region } from "@kit/world";

type Enter = { ok: true; pass: string } | { ok: false };

interface State {
  /** Spaces this region may fill. */
  free: number;
  /** Unused passes issued here. */
  inside: number;
  /** Pass -> null while unused, else the key of the leave call that used it. */
  passes: Map<string, string | null>;
  /** Key of an enter call -> its answer. */
  enters: Map<string, Enter>;
  /** At most one unacknowledged transfer per peer. */
  out: Map<Region, { seq: number; n: number }>;
  sent: Map<Region, number>;
  applied: Map<Region, number>;
  /** Counts commits: orders reports about this region. */
  v: number;
}

/** `emptySince`: since when this region has had no space at all (none to fill, none on its way out); null if it has one. */
interface Report { free: number; inside: number; emptySince: number | null; v: number; at: number }

const GOSSIP_MS = 300;
const MAX_AGE_MS = 4000;

export const object: Make = (node: Node<{ spaces: number }>) => {
  const me = node.region;
  const peers = node.regions.filter((r) => r !== me);
  const total = node.params.spaces;
  let S: State;
  /** In memory only: after a crash it starts again from now, which claims less. */
  let emptySince: number | null = null;
  const settleEmpty = () => {
    if (S.free > 0 || S.out.size > 0) emptySince = null;
    else emptySince ??= node.now();
  };

  // ---- group commit ---------------------------------------------------------
  let queue: { run: (d: State) => any; done: (x: any) => void; fail: (e: unknown) => void }[] = [];
  let flushing = false;
  /** Run `f` on the state; resolves once the result is on disk. */
  function tx<T>(f: (d: State) => T): Promise<T> {
    return new Promise<T>((done, fail) => {
      queue.push({ run: f, done, fail });
      if (!flushing) void flush();
    });
  }
  async function flush() {
    flushing = true;
    while (queue.length) {
      const batch = queue;
      queue = [];
      try {
        const draft = structuredClone(S);
        const results = batch.map((b) => b.run(draft));
        draft.v++;
        await node.kv.put("state", draft);
        S = draft;
        settleEmpty();
        batch.forEach((b, i) => b.done(results[i]));
      } catch (e) {
        batch.forEach((b) => b.fail(e));
      }
    }
    flushing = false;
  }

  // ---- reports and transfers ------------------------------------------------
  const view = new Map<Region, Report>();
  const report = (): Report => ({ free: S.free, inside: S.inside, emptySince, v: S.v, at: node.now() });
  function learn(from: Region, r: Report) {
    const old = view.get(from);
    if (!old || r.v > old.v || (r.v === old.v && r.at > old.at)) view.set(from, r);
  }

  /** Set aside `n` spaces for `to`, unless a transfer to it is still on the way. */
  function give(d: State, to: Region, n: number) {
    if (d.out.has(to) || n < 1 || d.free < n) return;
    const seq = (d.sent.get(to) ?? 0) + 1;
    d.sent.set(to, seq);
    d.out.set(to, { seq, n });
    d.free -= n;
  }

  async function receive(from: Region, x: { seq: number; n: number }) {
    return tx((d) => {
      if (x.seq <= (d.applied.get(from) ?? 0)) return false;
      d.applied.set(from, x.seq);
      d.free += x.n;
        return true;
    });
  }

  const acked = (to: Region, seq: number) =>
    tx((d) => {
      if (d.out.get(to)?.seq !== seq) return;
      d.out.delete(to);
      });

  const sending = new Set<Region>();
  async function deliver(to: Region) {
    const x = S.out.get(to);
    if (!x || sending.has(to)) return;
    sending.add(to);
    try {
      await node.send(to, { t: "xfer", x }, 1000);
      await acked(to, x.seq);
    } catch {
      // sent again on the next round
    } finally {
      sending.delete(to);
    }
  }

  const greeting = new Set<Region>();
  async function hello(to: Region) {
    if (greeting.has(to)) return;
    greeting.add(to);
    try {
      const r: Report = await node.send(to, { t: "hello", report: report() }, 1000);
      learn(to, r);
      // Even out: push some of the surplus to a poorer region.
      const diff = S.free - r.free;
      if (diff >= 2 && node.now() - r.at < 1000 && !S.out.has(to)) {
        await tx((d) => give(d, to, Math.min(d.free, Math.ceil(diff / 3))));
        void deliver(to);
      }
    } catch {
      // next round
    } finally {
      greeting.delete(to);
    }
  }

  // ---- operations -----------------------------------------------------------
  const take = (key: string) => (d: State): Enter | undefined => {
    const old = d.enters.get(key);
    if (old) return old;
    if (d.free < 1) return undefined;
    d.free--;
    d.inside++;
    const pass = `${me}.${d.passes.size + 1}.${Math.floor(node.random() * 2 ** 40).toString(36)}`;
    d.passes.set(pass, null);
    const answer: Enter = { ok: true, pass };
    d.enters.set(key, answer);
    return answer;
  };

  /**
   * Ask the others for some of their spaces. Answers with a time at which the
   * garage was seen to be full, or with nothing if a space may be had.
   */
  async function borrow(): Promise<number | undefined> {
    let got = false;
    const reports = await Promise.all(
      peers.map(async (p) => {
        const r: { report: Report; x?: { seq: number; n: number } } = await node.send(p, { t: "need" }, 1000);
        learn(p, r.report);
        if (r.x) {
          if (await receive(p, r.x)) got = true;
          void node.send(p, { t: "applied", seq: r.x.seq }, 1000).catch(() => {});
        }
        return r.report;
      }),
    );
    if (!got && emptySince !== null && reports.every((r) => r.emptySince !== null)) {
      // Every region has been empty from its `emptySince` to the look at it. If those spans overlap, the garage was full then.
      const from = Math.max(emptySince, ...reports.map((r) => r.emptySince!));
      const to = Math.min(node.now(), ...reports.map((r) => r.at));
      if (from <= to) return to;
    }
    if (!got) await node.sleep(10 + 40 * node.random());
    return undefined;
  }

  /** One round of borrowing at a time: callers that wait share it. */
  let borrowing: Promise<number | undefined> | undefined;

  async function enter(key: string): Promise<Enter> {
    const start = node.now();
    while (node.now() - start < 6000) {
      const known = S.enters.get(key);
      if (known) return known;
      if (S.free > 0) {
        const answer = await tx(take(key));
        if (answer) {
          if (S.free < 3) for (const p of peers) void hello(p);
          return answer;
        }
      }
      borrowing ??= borrow().finally(() => (borrowing = undefined));
      const fullAt = await borrowing;
      // "Full" counts only for a caller who was already waiting at that time.
      if (fullAt !== undefined && fullAt >= start) return tx((d) => d.enters.get(key) ?? (d.enters.set(key, { ok: false }), { ok: false as const }));
    }
    throw new Error("the spaces are moving: try again");
  }

  const use = (pass: string, key: string) =>
    tx((d): { ok: boolean } => {
      const by = d.passes.get(pass);
      if (by === undefined) return { ok: false };
      if (by !== null) return { ok: by === key };
      d.passes.set(pass, key);
      d.inside--;
      d.free++;
        return { ok: true };
    });

  async function leave(pass: unknown, key: string): Promise<{ ok: boolean }> {
    if (typeof pass !== "string") return { ok: false };
    const home = node.regions.find((r) => pass.startsWith(`${r}.`));
    if (!home) return { ok: false };
    if (home === me) return use(pass, key);
    return node.send(home, { t: "leave", pass, key }, 1500);
  }

  async function spacesFree() {
    await Promise.all(
      peers.map(async (p) => {
        const r = view.get(p);
        if (r && node.now() - r.at < MAX_AGE_MS) return;
        learn(p, await node.send(p, { t: "look" }, 1000));
      }),
    );
    let inside = S.inside;
    for (const p of peers) {
      const r = view.get(p)!;
      if (node.now() - r.at > MAX_AGE_MS) throw new Error(`no recent news from ${p}`);
      inside += r.inside;
    }
    // Reports are from slightly different moments, so the sum can overshoot.
    return { spaces: Math.max(0, total - inside) };
  }

  return {
    async start() {
      const at = node.regions.indexOf(me);
      const n = node.regions.length;
      S = (await node.kv.get("state")).value ?? {
        free: Math.floor(total / n) + (at < total % n ? 1 : 0),
        inside: 0,
        passes: new Map(),
        enters: new Map(),
        out: new Map(),
        sent: new Map(),
        applied: new Map(),
        v: 0,
      };
      settleEmpty();
      void (async () => {
        for (;;) {
          for (const p of peers) {
            void deliver(p);
            void hello(p);
          }
          await node.sleep(GOSSIP_MS);
        }
      })();
    },

    async call(op, args, ctx) {
      if (op === "free") return spacesFree();
      if (ctx.key === undefined) throw new Error("this operation needs a key");
      if (op === "enter") return enter(ctx.key);
      if (op === "leave") return leave(args?.pass, ctx.key);
      throw new Error(`unknown operation ${op}`);
    },

    async message(from, msg) {
      switch (msg.t) {
        case "hello":
          learn(from, msg.report);
          return report();
        case "look":
          return report();
        case "xfer":
          await receive(from, msg.x);
          return true;
        case "need": {
          if (S.free > 0 && !S.out.has(from)) await tx((d) => give(d, from, Math.ceil(d.free / 2)));
          return { report: report(), x: S.out.get(from) };
        }
        case "applied":
          await acked(from, msg.seq);
          return true;
        case "leave":
          return use(msg.pass, msg.key);
      }
    },
  };
};
