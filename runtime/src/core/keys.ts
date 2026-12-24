/**
 * Idempotency keys: what a call with this key answered.
 *
 * A key is kept for `ttlMs`, or until there are more than `max`, but never for
 * less than `keepMs`: the router may repeat a call that long, and a key that is
 * gone would let it run twice. A table that is full of younger keys is `full`,
 * and its node refuses new keyed calls instead of forgetting. After a key is
 * forgotten a retry runs again; `evicted` counts keys dropped by the count
 * limit before their `ttlMs`.
 */
import type { OpRequest, Outcome } from "./node.js";
import { failure } from "./errors.js";
import { encode } from "./journal.js";

export interface KeyRecord {
  op: string;
  /** Clock of the node that holds the record. */
  at: number;
  /** null: a fence. This copy promised never to run the key itself. */
  out: Outcome | null;
  /** Fingerprint of the arguments, if they could be read. */
  a?: string;
}
export type KeyEntry = [key: string, rec: KeyRecord];

export class KeyTable {
  private map = new Map<string, KeyRecord>();
  evicted = 0;

  constructor(private opts: { ttlMs: number; max: number; keepMs: number }) {}

  /** There is no room for another key, because none is old enough to be dropped. */
  full(now: number): boolean {
    this.sweep(now);
    if (this.map.size < this.opts.max) return false;
    const [oldest] = this.map.values();
    return oldest !== undefined && now - oldest.at < this.opts.keepMs;
  }

  get size() {
    return this.map.size;
  }

  get(key: string, now: number): KeyRecord | undefined {
    this.sweep(now);
    return this.map.get(key);
  }

  /** The first answer stays: a key has one result. A fence gives way to it. */
  set(key: string, rec: Omit<KeyRecord, "at">, now: number): KeyRecord {
    const old = this.map.get(key);
    if (old?.out) return old;
    this.map.delete(key); // keep insertion order = age order
    const r: KeyRecord = { op: rec.op, at: now, out: rec.out, ...(rec.a !== undefined && { a: rec.a }) };
    this.map.set(key, r);
    this.sweep(now);
    return r;
  }

  entries(): KeyEntry[] {
    return [...this.map];
  }

  /**
   * `shift` puts times of another node's clock on ours. Ages must survive a
   * move of the leader: keys that all look new would fill the table.
   */
  load(entries: KeyEntry[], shift = 0): void {
    for (const [k, r] of entries) {
      this.map.delete(k); // a key that was forgotten and used again belongs at the end
      this.map.set(k, shift ? { ...r, at: r.at + shift } : r);
    }
  }

  private sweep(now: number) {
    for (const [k, r] of this.map) {
      const old = now - r.at > this.opts.ttlMs;
      if (!old && (this.map.size <= this.opts.max || now - r.at < this.opts.keepMs)) break;
      if (!old) this.evicted++;
      this.map.delete(k);
    }
  }
}

export const validKey = (k: unknown): k is string => typeof k === "string" && k.length > 0 && k.length <= 200;

/** Short hash of a call's arguments; the order of object keys does not matter. Undefined if they cannot be encoded. */
export function fingerprint(args: unknown): string | undefined {
  const sorted = (x: any): any => {
    if (typeof x !== "object" || x === null) return x;
    if (Array.isArray(x)) return x.map(sorted);
    if (Object.getPrototypeOf(x) !== Object.prototype) return x;
    return { o: Object.keys(x).sort().map((k) => [k, sorted(x[k])]) }; // not the same as an array of pairs
  };
  let s: string;
  try {
    s = encode(sorted(args));
  } catch {
    return undefined;
  }
  let [a, b] = [0xdeadbeef, 0x41c6ce57]; // cyrb53
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

export function replay(rec: KeyRecord, req: OpRequest): Outcome {
  if (rec.op !== req.op) return failure("bad_argument", "no", `key ${JSON.stringify(req.key)} was already used for ${rec.op}`);
  // Answering would tell this caller that something ran which did not.
  const a = rec.a === undefined ? undefined : fingerprint(req.args);
  if (a !== undefined && a !== rec.a) return failure("bad_argument", "no", `key ${JSON.stringify(req.key)} was already used for ${rec.op} with other arguments`);
  return rec.out!.ok ? { ...rec.out!, replayed: true } : rec.out!;
}
