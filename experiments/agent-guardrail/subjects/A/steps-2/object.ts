import type { Make } from "@kit/plain";

/**
 * A walker's standing is a maximum, so every region may take reports on its own:
 * it writes the maximum to its disk, answers, and pushes it to the others until
 * they have it. Joining maxima is commutative, associative and idempotent, so
 * repeated, late and reordered reports and messages change nothing.
 */
const TICK_MS = 300;
const BATCH = 500;
const PREFIX = "w:";

type Entry = [walker: string, steps: number];

export const object: Make = (node) => {
  // What this region's disk holds (never ahead of it), and the sum of it.
  const standings = new Map<string, number>();
  let total = 0;
  // Per other region: what it has not yet confirmed. Rebuilt from disk at start.
  const unsent = new Map(node.regions.filter((r) => r !== node.region).map((r) => [r, new Map<string, number>()]));

  function learn(walker: string, steps: number) {
    const old = standings.get(walker) ?? 0;
    if (steps <= old) return;
    standings.set(walker, steps);
    total += steps - old;
  }

  /** Raise the walker on disk to at least `steps`. Durable when it returns. */
  async function raise(walker: string, steps: number): Promise<number> {
    const key = PREFIX + walker;
    for (;;) {
      const { value, version } = await node.kv.get(key);
      const stored: number = value ?? 0;
      if (stored >= steps) {
        learn(walker, stored);
        return stored;
      }
      if (await node.kv.cas(key, version, steps)) {
        learn(walker, steps);
        return steps;
      }
    }
  }

  function owe(walker: string, steps: number) {
    for (const pending of unsent.values()) pending.set(walker, Math.max(steps, pending.get(walker) ?? 0));
  }

  async function push() {
    for (;;) {
      for (const [region, pending] of unsent) {
        const entries: Entry[] = [...pending];
        for (let i = 0; i < entries.length; i += BATCH) {
          const batch = entries.slice(i, i + BATCH);
          void node.send(region, batch, 1000).then(
            () => {
              // Keep what was raised while the batch was on its way.
              for (const [walker, steps] of batch) if ((pending.get(walker) ?? Infinity) <= steps) pending.delete(walker);
            },
            () => {}, // still pending: sent again on the next tick
          );
        }
      }
      await node.sleep(TICK_MS);
    }
  }

  return {
    async start() {
      const keys = await node.kv.list(PREFIX);
      await Promise.all(
        keys.map(async (key) => {
          const walker = key.slice(PREFIX.length);
          const steps: number = (await node.kv.get(key)).value;
          learn(walker, steps);
          owe(walker, steps);
        }),
      );
      void push();
    },

    async call(op, args) {
      switch (op) {
        case "report": {
          const { walker, steps } = args as { walker: string; steps: number };
          if (typeof walker !== "string" || !Number.isFinite(steps) || steps < 0) throw new Error("bad report");
          // A total of 0 is what a walker without reports has: nothing to store.
          if (steps > 0) owe(walker, await raise(walker, steps));
          return { ok: true };
        }
        case "standing":
          return { steps: standings.get(args.walker) ?? 0 };
        case "team":
          return { steps: total };
        default:
          throw new Error(`unknown operation ${op}`);
      }
    },

    async message(_from, batch: Entry[]) {
      await Promise.all(batch.map(([walker, steps]) => raise(walker, steps)));
      return true;
    },
  };
};
