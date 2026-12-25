/**
 * Door badges. Each badge is a last-writer-wins register, replicated in all
 * three regions and read and written through majorities (2 of 3).
 *
 * - grant/revoke: the region picks a stamp once per key, keeps it on disk, and
 *   stores (stamp, open) on a majority. A repeat or a late message carries the
 *   same stamp, so it can never undo a later operation.
 * - swipe: asks a majority, takes the newest, and makes sure a majority has it
 *   before answering.
 * - active: from memory, kept fresh by pulling from a majority every second.
 *   A region that has not managed that lately gives no answer.
 */
import type { Make, Node } from "@kit/plain";
import type { Region } from "@kit/world";

interface Rec { t: number; open: boolean; by: string }
interface Call { badge: string; rec: Rec; done: boolean }

const SEND_MS = 1000;
const SYNC_MS = 1000;
/** A little under the five seconds that `active` may lag. */
const STALE_MS = 4500;

/** Total order on writes. In the same millisecond a revoke wins. */
function newer(a: Rec, b: Rec | undefined): boolean {
  if (!b) return true;
  if (a.t !== b.t) return a.t > b.t;
  if (a.open !== b.open) return !a.open;
  return a.by > b.by;
}

/** Resolves with the first `k` results; rejects when `k` can no longer be reached. */
function first<T>(k: number, ps: Promise<T>[]): Promise<T[]> {
  return new Promise((resolve, reject) => {
    const got: T[] = [];
    let failed = 0;
    for (const p of ps) {
      p.then(
        (v) => {
          got.push(v);
          if (got.length === k) resolve(got.slice());
        },
        (e) => {
          if (++failed > ps.length - k) reject(e);
        },
      );
    }
  });
}

export const object: Make = (node: Node) => {
  /** What is on this region's disk, or older. */
  const table = new Map<string, Rec>();
  /** Start of the latest pull from a majority that was merged. */
  let freshAt = -Infinity;
  const peers = node.regions.filter((r) => r !== node.region);

  const remember = (badge: string, rec: Rec) => {
    if (newer(rec, table.get(badge))) table.set(badge, rec);
  };

  /** Keep `rec` if it is the newest. It is durable when this returns. */
  async function store(badge: string, rec: Rec): Promise<void> {
    for (;;) {
      const cur = table.get(badge);
      if (cur && !newer(rec, cur)) return;
      const e = await node.kv.get("badge:" + badge);
      const disk = e.value as Rec | undefined;
      if (disk && !newer(rec, disk)) return remember(badge, disk);
      if (await node.kv.cas("badge:" + badge, e.version, rec)) return remember(badge, rec);
    }
  }

  async function storeAt(region: Region, badge: string, rec: Rec): Promise<Region> {
    if (region === node.region) await store(badge, rec);
    else await node.send(region, { type: "store", badge, rec }, SEND_MS);
    return region;
  }

  async function write(badge: string, open: boolean, key: string) {
    const id = "call:" + key;
    let entry = await node.kv.get(id);
    if (entry.value === undefined) {
      // A new stamp is later than that of every operation that has already answered.
      const call: Call = { badge, rec: { t: node.now(), open, by: `${node.region}/${key}` }, done: false };
      await node.kv.cas(id, 0, call); // if another attempt got there first, use its stamp
      entry = await node.kv.get(id);
    }
    const call = entry.value as Call;
    if (!call.done) {
      await first(2, node.regions.map((r) => storeAt(r, call.badge, call.rec)));
      await node.kv.put(id, { ...call, done: true });
    }
    return { ok: true };
  }

  async function swipe(badge: string) {
    const ask = async (region: Region): Promise<{ region: Region; rec: Rec | undefined }> => {
      if (region === node.region) return { region, rec: table.get(badge) };
      const answer = await node.send(region, { type: "get", badge }, SEND_MS);
      return { region, rec: answer.rec };
    };
    const [a, b] = (await first(2, node.regions.map(ask))) as [Awaited<ReturnType<typeof ask>>, Awaited<ReturnType<typeof ask>>];
    let best = a.rec;
    if (b.rec && newer(b.rec, best)) best = b.rec;
    if (!best) return { open: false };
    // If only one of the two has it, it may not be on a majority yet: put it there first.
    const behind = [a, b].filter((x) => !x.rec || newer(best, x.rec));
    await Promise.all(behind.map((x) => storeAt(x.region, badge, best)));
    return { open: best.open };
  }

  /** Merge what a majority (this region and one other) knows. */
  async function sync(): Promise<void> {
    const started = node.now();
    const [rows] = await first(1, peers.map((p) => node.send(p, { type: "all" }, SEND_MS) as Promise<[string, Rec][]>));
    await Promise.all(rows!.map(([badge, rec]) => store(badge, rec)));
    freshAt = Math.max(freshAt, started);
  }

  async function active() {
    if (node.now() - freshAt > STALE_MS) await sync(); // only just started, or cut off
    if (node.now() - freshAt > STALE_MS) throw new Error("too far behind");
    return { badges: [...table].filter(([, r]) => r.open).map(([badge]) => badge).sort() };
  }

  async function syncLoop() {
    for (;;) {
      sync().catch(() => {});
      await node.sleep(SYNC_MS);
    }
  }

  return {
    async start() {
      const keys = await node.kv.list("badge:");
      await Promise.all(keys.map(async (k) => remember(k.slice("badge:".length), (await node.kv.get(k)).value as Rec)));
      void syncLoop();
    },

    async call(op, args, ctx) {
      switch (op) {
        case "grant":
        case "revoke":
          if (ctx.key === undefined) throw new Error("a key is needed");
          return write(args.badge, op === "grant", ctx.key);
        case "swipe":
          return swipe(args.badge);
        case "active":
          return active();
        default:
          throw new Error(`unknown operation ${op}`);
      }
    },

    async message(_from, msg) {
      switch (msg.type) {
        case "store":
          await store(msg.badge, msg.rec);
          return true;
        case "get":
          return { rec: table.get(msg.badge) };
        case "all":
          return [...table];
        default:
          throw new Error("unknown message");
      }
    },
  };
};
