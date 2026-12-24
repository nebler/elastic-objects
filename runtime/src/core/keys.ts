/**
 * Idempotency keys: what a call with this key answered.
 *
 * Retention is bounded by age and by count, whichever ends first. After that
 * a key is forgotten and a retry runs again; `evicted` counts keys dropped by
 * the count limit before their time.
 */
import type { OpRequest, Outcome } from "./node.js";
import { failure } from "./errors.js";

export interface KeyRecord {
  op: string;
  /** Clock of the node that holds the record. */
  at: number;
  /** null: a fence. This copy promised never to run the key itself. */
  out: Outcome | null;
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
    const r = { op: rec.op, at: now, out: rec.out };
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

export function replay(rec: KeyRecord, req: OpRequest): Outcome {
  if (rec.op !== req.op) return failure("bad_argument", "no", `key ${JSON.stringify(req.key)} was already used for ${rec.op}`);
  return rec.out!.ok ? { ...rec.out!, replayed: true } : rec.out!;
}
