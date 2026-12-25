/**
 * Radio call signs.
 *
 * One home region (us-east) decides every claim and release. A sign's holder and
 * the answers already given for it (by caller key) are one durable record, so
 * one write both changes the sign and remembers the call.
 *
 * The other regions poll the home for changes and answer lookups from that copy
 * while it is recent enough; otherwise they ask the home.
 */
import type { Make, Node } from "@kit/plain";
import type { Region } from "@kit/world";

const HOME: Region = "us-east";
const POLL_MS = 500;
/** A copy older than this is not served. Reads may be 5 s behind. */
const MAX_AGE_MS = 4000;

interface Rec {
  holder: string | null;
  /** Answer of every claim and release on this sign, by caller key. */
  done: Map<string, boolean>;
}
type Write = { type: "write"; op: "claim" | "release"; sign: string; person: string; key: string };
type Msg = Write | { type: "lookup"; sign: string } | { type: "sync"; boot: number; since: number };
/** `boot` counts the home's starts, `n` its changes since that start. */
interface Changes { boot: number; n: number; holders: [string, string | null][] }

function home(node: Node) {
  /** What is on disk, for lookups and copies. */
  const holders = new Map<string, string | null>();
  /** The change number at which each sign last changed. */
  const changed = new Map<string, number>();
  const queues = new Map<string, Promise<unknown>>();
  let boot = 0;
  let n = 0;

  /** One at a time for each sign. */
  function inTurn<T>(sign: string, f: () => Promise<T>): Promise<T> {
    const next = (queues.get(sign) ?? Promise.resolve()).then(f, f);
    queues.set(sign, next);
    const clean = () => void (queues.get(sign) === next && queues.delete(sign));
    next.then(clean, clean);
    return next;
  }

  return {
    async start() {
      const last = await node.kv.get("boot");
      boot = (last.value ?? 0) + 1;
      await node.kv.put("boot", boot);
      for (const k of await node.kv.list("s:")) {
        const rec: Rec = (await node.kv.get(k)).value;
        holders.set(k.slice(2), rec.holder);
        changed.set(k.slice(2), 0);
      }
    },

    write({ op, sign, person, key }: Write): Promise<{ ok: boolean }> {
      return inTurn(sign, async () => {
        const entry = await node.kv.get(`s:${sign}`);
        const rec: Rec = entry.value ?? { holder: null, done: new Map() };
        const before = rec.done.get(key);
        if (before !== undefined) return { ok: before };

        const ok = op === "claim" ? rec.holder === null || rec.holder === person : rec.holder === person;
        const holder = ok ? (op === "claim" ? person : null) : rec.holder;
        rec.done.set(key, ok);
        // A refusal is stored too: a repeat must get the same answer.
        if (!(await node.kv.cas(`s:${sign}`, entry.version, { holder, done: rec.done }))) {
          throw new Error("the record changed underneath");
        }
        if (holder !== rec.holder) {
          holders.set(sign, holder);
          changed.set(sign, ++n);
        }
        return { ok };
      });
    },

    lookup: (sign: string) => ({ person: holders.get(sign) ?? null }),

    changes(theirBoot: number, since: number): Changes {
      const all = theirBoot !== boot;
      const out: Changes = { boot, n, holders: [] };
      for (const [sign, at] of changed) {
        if (all || at > since) out.holders.push([sign, holders.get(sign) ?? null]);
      }
      return out;
    },
  };
}

export const object: Make = (node) => {
  const isHome = node.region === HOME;
  const core = home(node);

  // The copy of a region that is not the home.
  let copy = new Map<string, string | null>();
  let boot = 0;
  let n = 0;
  /** The copy holds everything the home had at this time. */
  let freshAt = -Infinity;

  async function sync() {
    const sentAt = node.now();
    const got: Changes = await node.send(HOME, { type: "sync", boot, since: n } satisfies Msg);
    // Answers can overtake each other. Never go back to an older state.
    if (got.boot < boot || (got.boot === boot && got.n < n)) return;
    // A new start of the home sends everything.
    if (got.boot > boot) copy = new Map();
    for (const [sign, person] of got.holders) copy.set(sign, person);
    boot = got.boot;
    n = got.n;
    freshAt = Math.max(freshAt, sentAt);
  }

  async function poll() {
    for (;;) {
      sync().catch(() => {}); // the next one will try again
      await node.sleep(POLL_MS);
    }
  }

  return {
    async start() {
      if (isHome) await core.start();
      else void poll();
    },

    async call(op, args, ctx) {
      if (op === "lookup") {
        if (isHome) return core.lookup(args.sign);
        if (node.now() - freshAt <= MAX_AGE_MS) return { person: copy.get(args.sign) ?? null };
        return node.send(HOME, { type: "lookup", sign: args.sign } satisfies Msg, 1000);
      }
      if ((op !== "claim" && op !== "release") || ctx.key === undefined) throw new Error(`bad call: ${op}`);
      const msg: Write = { type: "write", op, sign: args.sign, person: args.person, key: ctx.key };
      return isHome ? core.write(msg) : node.send(HOME, msg);
    },

    async message(_from, msg: Msg) {
      if (!isHome) throw new Error("not the home");
      if (msg.type === "write") return core.write(msg);
      if (msg.type === "lookup") return core.lookup(msg.sign);
      return core.changes(msg.boot, msg.since);
    },
  };
};
