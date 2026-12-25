/**
 * Door badges. One region (the home) owns the truth: every grant, revoke and swipe is
 * decided there, so a swipe after an answered revoke cannot see the old value. The other
 * regions only forward, except for `active`, which is served from a copy that is at most
 * a few seconds old.
 */
import type { Make } from "@kit/plain";
import type { Region } from "@kit/world";

const HOME: Region = "us-east"; // nearest to both others
const POLL_MS = 1000;
/** `active` may be 5 s behind: serve a copy only while it is younger than this. */
const FRESH_MS = 4500;

/** One record, so that the badges and the keys that changed them are written atomically. */
interface State {
  open: Set<string>;
  /** Keys that have been applied. Never dropped: a repeat may come at any time. */
  done: Set<string>;
}

type Msg =
  | { op: "grant" | "revoke"; badge: string; key: string }
  | { op: "swipe"; badge: string }
  | { op: "active" };

export const object: Make = (node) => {
  const home = node.region === HOME;

  // --- at home ---
  /** Always what is on disk or older than a write still in flight (which has not been answered). */
  let state: State = { open: new Set(), done: new Set() };
  let queue: Promise<unknown> = Promise.resolve();

  function write(op: "grant" | "revoke", badge: string, key: string): Promise<{ ok: true }> {
    const run = queue.then(async () => {
      if (!state.done.has(key)) {
        const next: State = { open: new Set(state.open), done: new Set(state.done).add(key) };
        if (op === "grant") next.open.add(badge);
        else next.open.delete(badge);
        await node.kv.put("state", next);
        state = next;
      }
      return { ok: true as const };
    });
    queue = run.catch(() => {});
    return run;
  }

  async function decide(msg: Msg): Promise<any> {
    switch (msg.op) {
      case "grant":
      case "revoke":
        return write(msg.op, msg.badge, msg.key);
      case "swipe":
        return { open: state.open.has(msg.badge) };
      case "active":
        return { badges: [...state.open].sort() };
    }
  }

  const ask = (msg: Msg, timeoutMs: number): Promise<any> =>
    home ? decide(msg) : node.send(HOME, msg, timeoutMs);

  // --- the copy for `active`, away from home ---
  /** `at` is when the request was sent: the list is at least as new as that. */
  let copy: { badges: string[]; at: number } | undefined;

  async function refresh() {
    const at = node.now();
    const { badges } = await ask({ op: "active" }, 2000);
    if (!copy || at > copy.at) copy = { badges, at };
    return { badges: badges as string[], at };
  }

  return {
    async start() {
      if (home) {
        state = (await node.kv.get("state")).value ?? state;
        return;
      }
      void (async () => {
        for (;;) {
          refresh().catch(() => {}); // not awaited: a slow poll must not hold up the next
          await node.sleep(POLL_MS);
        }
      })();
    },

    async call(op, args, ctx) {
      switch (op) {
        case "grant":
        case "revoke":
          if (ctx.key === undefined) throw new Error(`${op} needs a key`);
          return ask({ op, badge: args.badge, key: ctx.key }, 2000);
        case "swipe":
          return ask({ op, badge: args.badge }, 1000);
        case "active": {
          if (home) return decide({ op });
          if (copy && node.now() - copy.at <= FRESH_MS) return { badges: [...copy.badges] };
          const got = await refresh();
          if (node.now() - got.at > FRESH_MS) throw new Error("the list is too old");
          return { badges: got.badges };
        }
        default:
          throw new Error(`unknown operation ${op}`);
      }
    },

    async message(_from, msg) {
      if (!home) throw new Error("not the home region");
      return decide(msg as Msg);
    },
  };
};
