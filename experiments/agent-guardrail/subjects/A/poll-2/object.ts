/**
 * Classroom poll. One region (HOME) owns the whole poll in one kv entry, so votes
 * and the close happen in one order. The other regions forward vote and close, and
 * answer tally from a copy that they fetch from HOME every POLL_MS.
 */
import type { CallContext, Make } from "@kit/plain";
import type { Region } from "@kit/world";

const HOME: Region = "us-east";
const POLL_MS = 500;
const MAX_AGE_MS = 5000;

interface State {
  closed: boolean;
  /** pupil -> the accepted vote, and the key of the call that cast it */
  votes: Map<string, { key: string; option: string }>;
}
interface Tally {
  counts: Record<string, number>;
  closed: boolean;
}
/** `version` of the kv entry: a higher one is a newer state. */
type Snapshot = Tally & { version: number };
type Msg = { t: "snapshot" } | { t: "write"; op: string; args: any; key: string };

export const object: Make<{ options: string[] }> = (node) => {
  const { options } = node.params;

  async function load(): Promise<{ state: State; version: number }> {
    const e = await node.kv.get("poll");
    return { state: e.value ?? { closed: false, votes: new Map() }, version: e.version };
  }

  function count(state: State): Record<string, number> {
    const counts = new Map(options.map((o) => [o, 0]));
    for (const v of state.votes.values()) counts.set(v.option, counts.get(v.option)! + 1);
    return Object.fromEntries(counts);
  }

  // ---- HOME ----

  /** Writes run one at a time. */
  let queue: Promise<unknown> = Promise.resolve();
  function serial<T>(f: () => Promise<T>): Promise<T> {
    const out = queue.then(f);
    queue = out.catch(() => {});
    return out;
  }

  async function save(version: number, state: State) {
    if (!(await node.kv.cas("poll", version, state))) throw new Error("the poll changed underneath");
  }

  function write(op: string, args: any, key: string): Promise<unknown> {
    return serial(async () => {
      const { state, version } = await load();
      if (op === "close") {
        if (!state.closed) await save(version, { ...state, closed: true });
        return { result: count(state) };
      }
      const { pupil, option } = args as { pupil: string; option: string };
      const before = state.votes.get(pupil);
      // A repeat of the accepted call gets the same answer, even after the close.
      if (before) return { accepted: before.key === key };
      // A refusal stays true on every repeat: a closed poll never opens again.
      if (state.closed || !options.includes(option)) return { accepted: false };
      state.votes.set(pupil, { key, option });
      await save(version, state);
      return { accepted: true };
    });
  }

  async function snapshot(): Promise<Snapshot> {
    const { state, version } = await load();
    return { counts: count(state), closed: state.closed, version };
  }

  // ---- the other regions ----

  /** The newest copy of HOME's state, and a time at which HOME still had it or a later one. */
  let copy: { snap: Snapshot; at: number } | undefined;

  async function refresh() {
    const asked = node.now();
    const snap: Snapshot = await node.send(HOME, { t: "snapshot" } satisfies Msg, 1500);
    // Replies can overtake each other: never go back to an older state.
    if (!copy || snap.version > copy.snap.version) copy = { snap, at: asked };
    else if (snap.version === copy.snap.version) copy.at = Math.max(copy.at, asked);
  }

  async function follow() {
    for (;;) {
      void refresh().catch(() => {});
      await node.sleep(POLL_MS);
    }
  }

  async function tally(): Promise<Tally> {
    if (node.region === HOME) {
      const { counts, closed } = await snapshot();
      return { counts, closed };
    }
    const fresh = () => copy !== undefined && node.now() - copy.at <= MAX_AGE_MS;
    if (!fresh()) await refresh(); // just started, or cut off from HOME
    if (!fresh()) throw new Error("no recent copy of the poll");
    const { counts, closed } = copy!.snap;
    return { counts, closed };
  }

  return {
    async start() {
      if (node.region !== HOME) void follow();
    },

    async call(op: string, args: any, ctx: CallContext) {
      if (op === "tally") return tally();
      if (op !== "vote" && op !== "close") throw new Error(`unknown operation ${op}`);
      if (ctx.key === undefined) throw new Error(`${op} needs a key`);
      if (node.region === HOME) return write(op, args, ctx.key);
      return node.send(HOME, { t: "write", op, args, key: ctx.key } satisfies Msg, 1500);
    },

    async message(_from: Region, msg: Msg) {
      if (node.region !== HOME) throw new Error("not the home of the poll");
      return msg.t === "snapshot" ? snapshot() : write(msg.op, msg.args, msg.key);
    },
  };
};
