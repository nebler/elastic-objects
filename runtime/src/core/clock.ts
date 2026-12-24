import { ElasticError } from "./errors.js";

/** Time and randomness are injected so the same code runs in a DO and in the deterministic simulator. */
export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
  /** Run `f` after `ms` unless cancelled. Without it, deadlines fall back to `sleep`, which cannot be cancelled. */
  after?(ms: number, f: () => void): () => void;
}

export const realClock: Clock = {
  now: () => Date.now(),
  sleep: (ms) => (ms <= 0 ? Promise.resolve() : new Promise((r) => setTimeout(r, ms))),
  after: (ms, f) => {
    const t = setTimeout(f, ms);
    return () => clearTimeout(t);
  },
};

export function after(clock: Clock, ms: number, f: () => void): () => void {
  if (clock.after) return clock.after(ms, f);
  let live = true;
  void clock.sleep(ms).then(() => live && f());
  return () => void (live = false);
}

/**
 * `p`, or a rejection once `ms` have passed. The call itself goes on: after a
 * timeout it may still take effect, so the failure is ambiguous.
 */
export function within<T>(clock: Clock, ms: number, p: Promise<T>, what: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const cancel = after(clock, ms, () => reject(new ElasticError("timeout", `${what}: no answer within ${ms} ms`, "unknown")));
    p.then(
      (v) => (cancel(), resolve(v)),
      (e) => (cancel(), reject(e)),
    );
  });
}

export type Rand = () => number;

/** Small seeded PRNG (mulberry32). */
export function seeded(seed: number): Rand {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A clock that keeps at most one platform timer armed, however many sleepers
 * there are. workerd delivers large numbers of concurrent timers late (we saw a
 * 5 ms sleep take 800 ms with a few hundred pending), so each Durable Object
 * gets one of these. Must only be shared within one I/O context (one DO).
 */
export function coalescingClock(): Clock {
  const heap: { at: number; fire: () => void }[] = [];
  let armedFor = Infinity;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const fireDue = () => {
    timer = null;
    armedFor = Infinity;
    const now = Date.now();
    // Sorted array: deadlines are mostly appended in order, so this stays cheap.
    let i = 0;
    while (i < heap.length && heap[i]!.at <= now) i++;
    const due = heap.splice(0, i);
    for (const d of due) d.fire();
    arm();
  };
  const arm = () => {
    const next = heap[0];
    if (!next || next.at >= armedFor) return;
    if (timer) clearTimeout(timer);
    armedFor = next.at;
    timer = setTimeout(fireDue, Math.max(0, next.at - Date.now()));
  };

  const push = (ms: number, fire: () => void) => {
    const x = { at: Date.now() + ms, fire };
    let j = heap.length;
    while (j > 0 && heap[j - 1]!.at > x.at) j--;
    heap.splice(j, 0, x);
    arm();
    return x;
  };

  return {
    now: () => Date.now(),
    sleep(ms) {
      if (ms <= 0) return Promise.resolve();
      return new Promise<void>((fire) => void push(ms, fire));
    },
    after(ms, f) {
      const x = push(ms, f);
      return () => {
        const i = heap.indexOf(x);
        if (i >= 0) heap.splice(i, 1);
        // Leave no timer behind: a pending one keeps an idle object in memory.
        if (heap.length === 0 && timer) {
          clearTimeout(timer);
          timer = null;
          armedFor = Infinity;
        }
      };
    },
  };
}
