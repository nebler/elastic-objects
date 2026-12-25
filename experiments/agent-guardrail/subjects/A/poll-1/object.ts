/**
 * One home region owns the poll: every vote and the close are decided there, in
 * one kv entry, so "has this pupil voted", "is it closed" and the result are
 * changed atomically. The other regions forward writes, and keep a copy for
 * `tally` that they refresh in a loop.
 */
import type { Make, Node } from "@kit/plain";
import type { Region } from "@kit/world";

const HOME: Region = "us-east";
const KEY = "poll";
const REFRESH_MS = 500;
/** A tally older than this is not given out. Below the 5 s that reads may lag. */
const MAX_AGE_MS = 4500;

interface State {
  /** By pupil: the one accepted vote, and the key of the call that made it. */
  votes: Map<string, { option: string; key: string }>;
  closed: boolean;
}
interface Tally {
  counts: Record<string, number>;
  closed: boolean;
}
/** A tally and the version of the state it was counted from. */
type Snapshot = Tally & { version: number };

export const object: Make = (node: Node<{ options: string[] }>) => {
  const { options } = node.params;

  // ---- at home --------------------------------------------------------------

  const load = async (): Promise<{ state: State; version: number }> => {
    const e = await node.kv.get(KEY);
    return { state: e.value ?? { votes: new Map(), closed: false }, version: e.version };
  };

  const count = (s: State): Record<string, number> => {
    const n = new Map(options.map((o) => [o, 0]));
    for (const v of s.votes.values()) n.set(v.option, n.get(v.option)! + 1);
    return Object.fromEntries(n);
  };

  /** Writes happen one at a time; the compare-and-set guards the entry all the same. */
  let tail: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(f: () => Promise<T>): Promise<T> => {
    const out = tail.then(f);
    tail = out.catch(() => {});
    return out;
  };

  const vote = (pupil: string, option: string, key: string) =>
    inTurn(async () => {
      const { state, version } = await load();
      const had = state.votes.get(pupil);
      // A repeat of the call that was accepted gets the same answer, also after the close.
      if (had) return { accepted: had.key === key };
      if (state.closed || !options.includes(option)) return { accepted: false };
      state.votes.set(pupil, { option, key });
      if (!(await node.kv.cas(KEY, version, state))) throw new Error("the poll changed underneath");
      return { accepted: true };
    });

  const close = () =>
    inTurn(async () => {
      const { state, version } = await load();
      if (!state.closed) {
        state.closed = true;
        if (!(await node.kv.cas(KEY, version, state))) throw new Error("the poll changed underneath");
      }
      // No vote is added once closed, so this is the same every time.
      return { result: count(state) };
    });

  const snapshot = async (): Promise<Snapshot> => {
    const { state, version } = await load();
    return { counts: count(state), closed: state.closed, version };
  };

  const atHome = (msg: any): Promise<any> => {
    switch (msg.op) {
      case "vote":
        return vote(msg.pupil, msg.option, msg.key);
      case "close":
        return close();
      case "snapshot":
        return snapshot();
      default:
        throw new Error(`unknown message ${msg.op}`);
    }
  };

  // ---- away: the copy for tally ---------------------------------------------

  let copy: Snapshot | undefined;
  /** The copy holds everything that was accepted before this moment. */
  let asOf = -Infinity;

  const refresh = async () => {
    const sent = node.now();
    const got: Snapshot = await node.send(HOME, { op: "snapshot" }, 2000);
    // Answers can overtake each other: never go back to an older state.
    if (!copy || got.version >= copy.version) copy = got;
    asOf = Math.max(asOf, sent);
  };

  const tally = async (): Promise<Tally> => {
    if (node.region === HOME) {
      const { counts, closed } = await snapshot();
      return { counts, closed };
    }
    if (!copy || node.now() - asOf > MAX_AGE_MS) await refresh();
    if (!copy || node.now() - asOf > MAX_AGE_MS) throw new Error("no recent tally");
    return { counts: { ...copy.counts }, closed: copy.closed };
  };

  return {
    async start() {
      if (node.region === HOME) return;
      // Not awaited, and one request per tick so that a lost one does not hold up the next.
      void (async () => {
        for (;;) {
          refresh().catch(() => {});
          await node.sleep(REFRESH_MS);
        }
      })();
    },

    async call(op, args, ctx) {
      if (op === "tally") return tally();
      let msg: any;
      if (op === "vote") msg = { op, pupil: args.pupil, option: args.option, key: ctx.key };
      else if (op === "close") msg = { op };
      else throw new Error(`unknown operation ${op}`);
      return node.region === HOME ? atHome(msg) : node.send(HOME, msg, 1500);
    },

    async message(_from, msg) {
      return atHome(msg);
    },
  };
};
