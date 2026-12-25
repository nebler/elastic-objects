/**
 * Raffle.
 *
 * Entries stay in the region where they are made, so `enter` is local. The draw
 * is run by one region (the host): it seals all three regions, which freezes
 * their lists, picks from the union and records the result once. Nothing is
 * revealed before it is recorded.
 *
 * A region that is not sealed knows that there has been no draw. A sealed one
 * that does not know the result asks the host, or fails the call.
 */
import type { Make } from "@kit/plain";
import type { Region } from "@kit/world";

const HOST: Region = "us-east";

interface Result { winner: string; entrants: string[] }
interface State {
  sealed: boolean;
  /** Entries taken in this region. Frozen once sealed. */
  people: Set<string>;
  /** What each `enter` key was told, if it was told `ok: true`. */
  accepted: Set<string>;
}
type Msg = { t: "draw" } | { t: "seal" } | { t: "peek" } | { t: "tell"; result: Result };

export const object: Make = (node) => {
  let state: State = { sealed: false, people: new Set(), accepted: new Set() };
  /** Only ever set from a result that the host has on disk. */
  let result: Result | undefined;

  // Group commit: everything changed before a write starts goes in that write.
  let last: Promise<void> = Promise.resolve();
  let next: Promise<void> | undefined;
  const save = (): Promise<void> =>
    (next ??= last.catch(() => {}).then(() => {
      next = undefined;
      return (last = node.kv.put("state", state));
    }));

  const keep = async (r: Result) => {
    result = r;
    await node.kv.put("result", r);
  };

  /** The result if there is one by now. Throws if that cannot be found out. */
  const lookUp = async (): Promise<Result | undefined> => {
    if (result) return result;
    if (node.region === HOST) {
      const stored = (await node.kv.get("result")).value as Result | undefined;
      return (result ??= stored);
    }
    const r = (await node.send(HOST, { t: "peek" } satisfies Msg, 1000)) as Result | null;
    if (r) await keep(r);
    return r ?? undefined;
  };

  const seal = async (): Promise<string[]> => {
    state.sealed = true;
    const people = [...state.people];
    await save();
    return people;
  };

  /** Runs on the host only. */
  const hold = async (): Promise<Result> => {
    const before = await lookUp();
    if (before) return before;
    const lists = await Promise.all(
      node.regions.map((r) => (r === HOST ? seal() : (node.send(r, { t: "seal" } satisfies Msg, 1000) as Promise<string[]>))),
    );
    const entrants = [...new Set(lists.flat())].sort();
    if (entrants.length === 0) throw new Error("nobody has entered");
    const winner = entrants[Math.floor(node.random() * entrants.length)]!;
    // The first record wins: draws that run at the same time end up with it.
    await node.kv.cas("result", 0, { winner, entrants } satisfies Result);
    const final = (result = (await node.kv.get("result")).value as Result);
    // So that `status` is local everywhere. A region that misses this asks.
    await Promise.allSettled(
      node.regions.filter((r) => r !== HOST).map((r) => node.send(r, { t: "tell", result: final } satisfies Msg, 500)),
    );
    return final;
  };

  return {
    async start() {
      state = (await node.kv.get("state")).value ?? state;
      result = (await node.kv.get("result")).value;
    },

    async call(op, args, ctx) {
      if (op === "enter") {
        const key = ctx.key!;
        if (!state.accepted.has(key)) {
          if (state.sealed) {
            // While the draw is still running this entry may be left out. The result may also
            // have arrived while we asked, and another try of this call been told so.
            if (((await lookUp()) ?? result) && !state.accepted.has(key)) return { ok: false };
          }
          // Looked at again: the region may have been sealed while we waited.
          if (!state.sealed) state.people.add(args.person);
          state.accepted.add(key);
        }
        await save();
        return { ok: true };
      }
      if (op === "draw") {
        if (result) return result;
        if (node.region === HOST) return hold();
        const r = (await node.send(HOST, { t: "draw" } satisfies Msg, 2800)) as Result;
        await keep(r);
        return r;
      }
      if (op === "status") {
        // Not sealed: no draw can have finished.
        const r = result ?? (state.sealed ? await lookUp() : undefined);
        return r ? { drawn: true, winner: r.winner } : { drawn: false, winner: null };
      }
      throw new Error(`unknown operation ${op}`);
    },

    async message(_from, msg: Msg) {
      if (msg.t === "seal") return seal();
      if (msg.t === "draw") return hold();
      if (msg.t === "peek") return (await lookUp()) ?? null;
      await keep(msg.result);
      return true;
    },
  };
};
