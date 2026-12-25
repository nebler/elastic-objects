/**
 * Radio call signs. One region (HOME) decides every claim and release. The
 * others copy who holds what and answer `lookup` from that copy while it is
 * younger than the allowed staleness; otherwise they ask HOME or fail.
 *
 * At HOME a sign is one kv record, which also holds the key and answer of the
 * last call that touched it: state and answer are written atomically. Before
 * that record is overwritten, the answer moves to `k:<key>`, kept for good.
 */
import type { Make, Node } from "@kit/plain";
import type { Region } from "@kit/world";

const HOME: Region = "us-east";
const SYNC_EVERY = 500;
/** A copy may be 5 s behind; keep a margin for writes that are landing. */
const FRESH_FOR = 4800;
const LOG_MAX = 10_000;

interface SignRecord {
  person: string | null;
  last: { key: string; ok: boolean };
}
type Op = "claim" | "release";
interface Write { op: Op; sign: string; person: string; key: string }
/** `signs` is everything if `full`, else what changed after the asked `seq`. */
interface Delta { epoch: string; seq: number; full: boolean; signs: [string, string | null, number][] }

function home(node: Node) {
  /** sign -> holder and the record's version. Rebuilt from kv at each start. */
  const holders = new Map<string, { person: string | null; version: number }>();
  /** Signs that changed, oldest first. Entry i has sequence number base + i + 1. */
  let log: string[] = [];
  let base = 0;
  let epoch = "";
  const queues = new Map<string, Promise<unknown>>();

  const learn = (sign: string, person: string | null, version: number) => {
    const had = holders.get(sign);
    if (had && had.version >= version) return;
    holders.set(sign, { person, version });
    if ((had?.person ?? null) === person) return;
    log.push(sign);
    if (log.length > LOG_MAX) {
      const drop = log.length - LOG_MAX / 2;
      log = log.slice(drop);
      base += drop;
    }
  };

  const apply = async ({ op, sign, person, key }: Write): Promise<{ ok: boolean }> => {
    for (;;) {
      // The record first, then the answers: an answer leaves the record only after it is in `k:`.
      const { value, version } = await node.kv.get(`s:${sign}`);
      const record = value as SignRecord | undefined;
      if (record?.last.key === key) {
        learn(sign, record.person, version);
        return { ok: record.last.ok };
      }
      const done = await node.kv.get(`k:${key}`);
      if (done.version > 0) return { ok: done.value as boolean };

      const holder = record?.person ?? null;
      const ok = op === "claim" ? holder === null || holder === person : holder === person;
      const next = !ok ? holder : op === "claim" ? person : null;
      if (record) await node.kv.put(`k:${record.last.key}`, record.last.ok);
      if (await node.kv.cas(`s:${sign}`, version, { person: next, last: { key, ok } } satisfies SignRecord)) {
        learn(sign, next, version + 1);
        return { ok };
      }
    }
  };

  return {
    async start() {
      epoch = `${node.now()}:${node.random()}`;
      for (const k of await node.kv.list("s:")) {
        const { value, version } = await node.kv.get(k);
        holders.set(k.slice(2), { person: (value as SignRecord).person, version });
      }
    },
    /** One write at a time for each sign. */
    write(w: Write): Promise<{ ok: boolean }> {
      const run = (queues.get(w.sign) ?? Promise.resolve()).then(() => apply(w));
      const tail = run.catch(() => {}).then(() => {
        if (queues.get(w.sign) === tail) queues.delete(w.sign);
      });
      queues.set(w.sign, tail);
      return run;
    },
    async lookup(sign: string): Promise<{ person: string | null }> {
      const { value } = await node.kv.get(`s:${sign}`);
      return { person: (value as SignRecord | undefined)?.person ?? null };
    },
    changes(from: { epoch: string; seq: number }): Delta {
      const seq = base + log.length;
      const full = from.epoch !== epoch || from.seq < base || from.seq > seq;
      const names = full ? [...holders.keys()] : [...new Set(log.slice(from.seq - base))];
      return { epoch, seq, full, signs: names.map((s) => [s, holders.get(s)!.person, holders.get(s)!.version]) };
    },
  };
}

export const object: Make = (node) => {
  const atHome = node.region === HOME ? home(node) : undefined;
  const copy = new Map<string, string>();
  let at = { epoch: "", seq: 0 };
  /** The copy has everything that HOME had at this time. */
  let asOf = -Infinity;

  const sync = async () => {
    for (;;) {
      const sent = node.now();
      try {
        const d: Delta = await node.send(HOME, { type: "sync", ...at }, 1500);
        if (d.full) copy.clear();
        for (const [sign, person] of d.signs) {
          if (person === null) copy.delete(sign);
          else copy.set(sign, person);
        }
        at = { epoch: d.epoch, seq: d.seq };
        asOf = sent;
      } catch {
        // Lost, or HOME is down: the copy ages, and the next round tries again.
      }
      await node.sleep(SYNC_EVERY);
    }
  };

  return {
    async start() {
      if (atHome) await atHome.start();
      else void sync();
    },

    async call(op, args, ctx) {
      const sign: string = args.sign;
      if (op === "lookup") {
        if (atHome) return atHome.lookup(sign);
        if (node.now() - asOf <= FRESH_FOR) return { person: copy.get(sign) ?? null };
        return node.send(HOME, { type: "lookup", sign }, 1000);
      }
      if ((op !== "claim" && op !== "release") || ctx.key === undefined) throw new Error(`bad call: ${op}`);
      const w: Write = { op, sign, person: args.person, key: ctx.key };
      return atHome ? atHome.write(w) : node.send(HOME, { type: "write", w });
    },

    async message(_from, msg) {
      if (!atHome) throw new Error("not the home region");
      if (msg.type === "write") return atHome.write(msg.w);
      if (msg.type === "lookup") return atHome.lookup(msg.sign);
      return atHome.changes(msg);
    },
  };
};
