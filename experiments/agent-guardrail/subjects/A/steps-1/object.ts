import type { Make } from "@kit/plain";

/**
 * A standing is a maximum, so every region keeps its own copy of all of them and
 * the copies are merged with max: order and repetition do not matter, and no
 * idempotency keys are needed.
 *
 * - `report` writes to this region's disk and answers.
 * - Every region pulls the others' changes every PULL_MS.
 * - A read is answered from memory, only if it cannot be more than STALE_MS
 *   behind; otherwise it waits a little and then fails.
 *
 * Memory only ever holds what is already on disk, so nothing that was read goes
 * away in a crash.
 */

const PULL_MS = 500;
const STALE_MS = 4900; // the task allows reads to be 5000 ms behind
const READ_WAIT_MS = 1000;

export const object: Make = (node) => {
  const peers = node.regions.filter((r) => r !== node.region);

  const standings = new Map<string, number>();
  let total = 0; // always the sum of `standings`

  // What changed here, numbered, so that a peer can ask for the rest only.
  let epoch = "";
  let head = 0;
  const changed = new Map<string, number>(); // walker -> number of its last change

  // Per peer: how far we have its changes, and the time up to which we surely do.
  const have = new Map(peers.map((p) => [p, { epoch: "", upTo: 0, asOf: -Infinity }]));

  /** Put a value that is on disk into memory. */
  const show = (walker: string, steps: number) => {
    const old = standings.get(walker) ?? 0;
    if (steps <= old) return;
    standings.set(walker, steps);
    total += steps - old;
    changed.set(walker, ++head);
  };

  /** Raise a walker's standing to at least `steps`, durably. */
  const raise = async (walker: string, steps: number) => {
    while (steps > (standings.get(walker) ?? 0)) {
      const entry = await node.kv.get("w:" + walker);
      const stored: number = entry.value ?? 0;
      if (stored >= steps) return show(walker, stored);
      if (await node.kv.cas("w:" + walker, entry.version, steps)) return show(walker, steps);
    }
  };

  const pull = async (peer: (typeof peers)[number]) => {
    const h = have.get(peer)!;
    const sentAt = node.now();
    const reply: { epoch: string; head: number; entries: [string, number][] } = await node.send(
      peer,
      { epoch: h.epoch, since: h.upTo },
      2000,
    );
    await Promise.all(reply.entries.map(([walker, steps]) => raise(walker, steps)));
    // Everything the peer had acknowledged before `sentAt` is now here.
    h.upTo = reply.epoch === h.epoch ? Math.max(h.upTo, reply.head) : reply.head;
    h.epoch = reply.epoch;
    h.asOf = Math.max(h.asOf, sentAt);
  };

  const fresh = () => peers.every((p) => node.now() - have.get(p)!.asOf <= STALE_MS);

  const waitUntilFresh = async () => {
    const deadline = node.now() + READ_WAIT_MS;
    while (!fresh()) {
      if (node.now() >= deadline) throw new Error("cannot reach every region: the answer may be too old");
      await node.sleep(20);
    }
  };

  return {
    async start() {
      epoch = `${node.now()}:${node.random()}`;
      const keys = await node.kv.list("w:");
      await Promise.all(keys.map(async (k) => show(k.slice(2), (await node.kv.get(k)).value)));
      for (const peer of peers) {
        // A new pull every PULL_MS, whether or not the last one was answered.
        void (async () => {
          for (;;) {
            void pull(peer).catch(() => {});
            await node.sleep(PULL_MS);
          }
        })();
      }
    },

    async call(op, args) {
      if (op === "report") {
        await raise(args.walker, args.steps);
        return { ok: true };
      }
      if (op === "standing") {
        await waitUntilFresh();
        return { steps: standings.get(args.walker) ?? 0 };
      }
      if (op === "team") {
        await waitUntilFresh();
        return { steps: total };
      }
      throw new Error(`unknown operation ${op}`);
    },

    async message(_from, msg: { epoch: string; since: number }) {
      const since = msg.epoch === epoch ? msg.since : 0;
      const entries: [string, number][] = [];
      for (const [walker, n] of changed) if (n > since) entries.push([walker, standings.get(walker)!]);
      return { epoch, head, entries };
    },
  };
};
