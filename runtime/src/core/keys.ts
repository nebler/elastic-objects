/**
 * Idempotency keys: what a call with this key answered.
 *
 * Retention is bounded by age and by count, whichever ends first. After that
 * a key is forgotten and a retry runs again; `evicted` counts keys dropped by
 * the count limit before their time.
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

  constructor(private opts: { ttlMs: number; max: number }) {}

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

  load(entries: KeyEntry[], now?: number): void {
    for (const [k, r] of entries) this.map.set(k, now === undefined ? r : { ...r, at: now });
  }

  private sweep(now: number) {
    for (const [k, r] of this.map) {
      const old = now - r.at > this.opts.ttlMs;
      if (!old && this.map.size <= this.opts.max) break;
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
    return Object.keys(x).sort().map((k) => [k, sorted(x[k])]);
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
