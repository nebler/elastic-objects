/**
 * Raffle. Entries are written only in the caller's region (one kv key per caller key).
 * A draw first marks every region "closed" and collects its entries, then the coordinator
 * decides once, by compare-and-set.
 *
 * The invariant behind the local answers: no result exists unless all three regions have
 * durably written `closed`. So a region that is not closed may say "not drawn" by itself,
 * and a closed region without the result must ask the coordinator.
 */
import type { Make, Node } from "@kit/plain";
import type { Region } from "@kit/world";

interface Result { winner: string; entrants: string[] }
interface Entry { person: string; ok: boolean }

const COORDINATOR: Region = "us-east";

export const object: Make = (node: Node) => {
  const kv = node.kv;
  const isCoordinator = node.region === COORDINATOR;
  let drawing: Promise<Result> | undefined;

  const stored = async (): Promise<Result | null> => (await kv.get("result")).value ?? null;

  /** The result, or null if there is none yet. Throws if that cannot be known now. */
  async function outcome(): Promise<Result | null> {
    const mine = await stored();
    if (mine) return mine;
    if (isCoordinator || !(await kv.get("closed")).value) return null;
    const theirs: Result | null = await node.send(COORDINATOR, { type: "result?" });
    if (theirs) await kv.put("result", theirs);
    return theirs;
  }

  /** Mark this region closed, then list who has entered here. In this order. */
  async function close(): Promise<string[]> {
    await kv.put("closed", true);
    const keys = await kv.list("entry:");
    const entries = await Promise.all(keys.map(async (k) => (await kv.get(k)).value as Entry));
    return entries.filter((e) => e.ok).map((e) => e.person);
  }

  async function enter(person: string, key: string): Promise<{ ok: boolean }> {
    const at = `entry:${key}`;
    const before: Entry | undefined = (await kv.get(at)).value;
    if (before) return { ok: before.ok };
    const ok = !(await outcome());
    // Two deliveries of one call may race: the first write decides for both.
    if (await kv.cas(at, 0, { person, ok } satisfies Entry)) return { ok };
    return { ok: ((await kv.get(at)).value as Entry).ok };
  }

  /** Coordinator only. */
  async function decide(): Promise<Result> {
    let result = await stored();
    if (!result) {
      const lists: string[][] = await Promise.all(
        node.regions.map((r) => (r === node.region ? close() : node.send(r, { type: "close" }, 2000))),
      );
      const entrants = [...new Set(lists.flat())].sort();
      if (entrants.length === 0) throw new Error("nobody has entered");
      const winner = entrants[Math.floor(node.random() * entrants.length)]!;
      await kv.cas("result", 0, { winner, entrants } satisfies Result);
      result = (await stored())!;
    }
    // Spread the word before answering. A region that misses it is closed, and asks.
    const tell = result;
    await Promise.all(
      node.regions
        .filter((r) => r !== node.region)
        .map((r) => node.send(r, { type: "drawn", result: tell }, 500).catch(() => {})),
    );
    return result;
  }

  /** Coordinator only: two studios at once share one run. */
  function drawHere(): Promise<Result> {
    drawing ??= decide().finally(() => (drawing = undefined));
    return drawing;
  }

  async function draw(): Promise<Result> {
    const mine = await stored();
    if (mine) return mine;
    if (isCoordinator) return drawHere();
    const result: Result = await node.send(COORDINATOR, { type: "draw" }, 5000);
    await kv.put("result", result);
    return result;
  }

  return {
    async call(op, args, ctx) {
      if (op === "enter") {
        if (ctx.key === undefined) throw new Error("enter needs a key");
        return enter(args.person, ctx.key);
      }
      if (op === "draw") {
        const r = await draw();
        return { winner: r.winner, entrants: r.entrants };
      }
      if (op === "status") {
        const r = await outcome();
        return { drawn: r !== null, winner: r?.winner ?? null };
      }
      throw new Error(`unknown operation ${op}`);
    },

    async message(_from, msg) {
      switch (msg.type) {
        case "close":
          return close();
        case "drawn":
          await kv.put("result", msg.result);
          return true;
        case "draw":
          return drawHere();
        case "result?":
          return stored();
        default:
          throw new Error(`unknown message ${msg.type}`);
      }
    },
  };
};
