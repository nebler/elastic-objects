/**
 * Durability: a redo journal with group commit and an output gate.
 *
 * A node changes its state in memory at once and tells the journal what
 * changed. The rule that makes this safe is the *output gate*: nothing leaves
 * the node (no reply, no message to another node) until every change made
 * before it is on disk. So nobody can ever have seen a change that a crash
 * undoes, and "acknowledged but not persisted" cannot happen by construction.
 *
 * Writes are coalesced: while one commit is in flight, every further change
 * waits for the next one, which writes them all in a single row. An idle
 * tick changes nothing and writes nothing.
 *
 * On disk there is one checkpoint (the whole durable image) and a ring of log
 * rows after it. A log row holds
 *   - `e`: entries to replay in order (lattice deltas), and
 *   - `s`: after-images of the small control sections that changed (escrow
 *     bank, role, ...). All are captured in one synchronous step, so each row
 *     is a consistent cut of the node.
 * A checkpoint is taken once the log has outgrown it, which keeps the total
 * bytes written linear in the bytes logged.
 */
import type { Clock } from "./clock.js";
import { ElasticError } from "./errors.js";
import { put } from "./guard.js";
import type { NodeStorage } from "./node.js";
import { type Sig, sameSig } from "./schema.js";

/** What a node must be able to tell the journal about itself. */
export interface JournalSource {
  /** Name -> capture function for every control section. */
  sections: Record<string, () => unknown>;
  /** The part of the image that log entries are replayed onto. */
  base(): unknown;
  /** Schema of the state that `base` and the entries hold. */
  sig?: Sig;
}

export interface Recovered {
  sections: Record<string, any>;
  base: any;
  entries: any[];
  /** Schema of the code that wrote it. */
  sig?: Sig;
}

interface Row {
  lsn: number;
  parts: number;
  data: string;
}

/** Sizes on disk. `ring` is part of the format: it must never change for an object that exists. The stress harness makes them small. */
export const limits = {
  /** Log rows kept between checkpoints, at most. Slots are reused, never deleted. */
  ring: 512,
  /** No checkpoint before the log is this long. */
  checkpointChars: 64 * 1024,
  /** SQLite-backed DO storage takes at most 2 MB per value; a char is at most 2 bytes. */
  partChars: 500_000,
};

/** Version of the layout below. Code refuses to load any other. */
const FORMAT = 3;

export const CHECKPOINT = "j/ckpt";
const slot = (lsn: number) => `j/log/${lsn % limits.ring}`;
const part = (key: string, i: number) => (i === 0 ? key : `${key}~${i}`);

export class Journal {
  readonly enabled: boolean;
  /** Cost counters: `rows` is what Cloudflare bills as "rows written". */
  readonly stats = { commits: 0, rows: 0, chars: 0, checkpoints: 0 };

  private dirty = new Set<string>();
  private entries: unknown[] = [];
  /** Something changed that must be on disk before the next output. */
  private hard = false;
  private inflight: Promise<void> | null = null;
  private next: Promise<void> | null = null;
  private failure: Error | null = null;

  private lsn = 0;
  private logRows = 0;
  private logChars = 0;
  private checkpointChars = 0;
  private checkpointParts = 0;
  /** The first commit of a new node, and any wholesale state change, is a checkpoint. */
  private wantCheckpoint = true;
  private wipe = false;
  /** Most rows one log entry has needed: `wipe` must delete that many per slot. */
  private slotParts = 1;

  constructor(
    private storage: NodeStorage,
    private clock: Clock,
    private opts: { durable: boolean; commitMs: number },
    private source: JournalSource,
    private onFatal?: (e: Error) => void,
  ) {
    this.enabled = opts.durable && typeof storage.write === "function";
  }

  // ---- recording changes ---------------------------------------------------

  /** Append a replayable entry. It must not be mutated afterwards. */
  log(entry: unknown): void {
    if (!this.enabled) return;
    this.entries.push(entry);
    this.hard = true;
  }

  /** A control section changed: its new value goes into the next commit. */
  mark(section: string): void {
    if (!this.enabled) return;
    this.dirty.add(section);
    this.hard = true;
  }

  /**
   * Like `mark`, for a change that is safe to lose (recovery redoes it): it
   * rides along with the next commit but does not cause one or delay output.
   */
  markSoft(section: string): void {
    if (this.enabled) this.dirty.add(section);
  }

  /** Soft changes made so far must be durable before the next output after all. */
  harden(): void {
    if (this.dirty.size) this.hard = true;
  }

  /** The base changed wholesale: write a checkpoint instead of a log row. */
  checkpoint(): void {
    if (!this.enabled) return;
    this.wantCheckpoint = this.hard = true;
  }

  /**
   * The node is finished: write one last small checkpoint and delete the log,
   * so nothing of the object's data stays behind.
   */
  tombstone(): void {
    this.checkpoint();
    this.wipe = this.enabled;
  }

  // ---- the output gate -----------------------------------------------------

  /** Resolves once every change recorded so far is durable; undefined if it already is. */
  settled(): Promise<void> | undefined {
    if (this.failure) return Promise.reject(this.failure);
    if (!this.hard) return this.inflight ?? undefined;
    if (!this.next) {
      this.next = this.commitNext();
      this.next.catch(() => {}); // reported through `failure`, even if nobody waits
    }
    return this.next;
  }

  /**
   * Hold `v` until it may leave the node. It is copied first: `v` can point
   * into live state, which later, uncommitted ops keep changing.
   */
  async release<T>(v: T): Promise<T> {
    const wait = this.settled();
    if (!wait) return v;
    const frozen = structuredClone(v);
    await wait;
    return frozen;
  }

  // ---- writing -------------------------------------------------------------

  private async commitNext(): Promise<void> {
    await this.inflight; // (null: still one microtask, so `next` is set before we clear it)
    if (this.opts.commitMs > 0) await this.clock.sleep(this.opts.commitMs);
    this.next = null;
    this.inflight = this.commit();
    try {
      await this.inflight;
    } catch (e) {
      // Memory is now ahead of the disk and nobody was told. The only safe
      // continuation is to drop this instance and recover from storage.
      this.failure ??= new Error(`storage write failed: ${e}`);
      this.onFatal?.(this.failure);
      throw this.failure;
    } finally {
      this.inflight = null;
    }
  }

  private async commit(): Promise<void> {
    // Capture synchronously: one instant, one consistent cut.
    const { sections, base } = this.source;
    const full = this.wantCheckpoint || this.logRows >= limits.ring || this.logChars > Math.max(limits.checkpointChars, this.checkpointChars);
    const names = full ? Object.keys(sections) : [...this.dirty];
    const s = Object.fromEntries(names.map((n) => [n, sections[n]!()]));
    const data = encode(full ? { v: FORMAT, sig: this.source.sig, s, b: base.call(this.source), slotParts: this.slotParts } : { s, e: this.entries });
    this.entries = [];
    this.dirty.clear();
    this.hard = this.wantCheckpoint = false;

    const lsn = ++this.lsn;
    const key = full ? CHECKPOINT : slot(lsn);
    const parts = Math.max(1, Math.ceil(data.length / limits.partChars));
    const rows: Record<string, unknown> = {};
    for (let i = 0; i < parts; i++) {
      rows[part(key, i)] = { lsn, parts, data: data.slice(i * limits.partChars, (i + 1) * limits.partChars) } satisfies Row;
    }
    if (full) {
      for (let i = parts; i < this.checkpointParts; i++) rows[part(key, i)] = undefined;
      this.checkpointParts = parts;
      this.checkpointChars = data.length;
      this.logRows = this.logChars = 0;
      if (this.wipe) {
        for (let l = 1; l <= Math.min(limits.ring, lsn); l++) for (let i = 0; i < this.slotParts; i++) rows[part(slot(l), i)] = undefined;
        this.wipe = false;
      }
      this.stats.checkpoints++;
    } else {
      this.logRows++;
      this.logChars += data.length;
      this.slotParts = Math.max(this.slotParts, parts);
    }
    this.stats.commits++;
    this.stats.rows += Object.keys(rows).length;
    this.stats.chars += data.length;
    await this.storage.write!(rows);
  }

  // ---- recovery ------------------------------------------------------------

  /** Read back the last durable image, or null if this node never committed. */
  async load(): Promise<Recovered | null> {
    if (!this.enabled) return null;
    const ck = await this.read(CHECKPOINT, null);
    if (!ck) return null;
    const { v, sig, s, b, slotParts = 1 } = decode(ck.data) as { v?: number; sig?: Sig; s: Record<string, unknown>; b: unknown; slotParts?: number };
    if ((v ?? 1) !== FORMAT) throw new ElasticError("version", `the journal has format ${v ?? 1}, and this code reads ${FORMAT} only: this object was written by another release of the runtime (0.${v ?? 1}). Nothing was changed. Deploy that release again, or give the object a new name and copy its data over`);
    const out: Recovered = { sections: s, base: b, entries: [], sig };
    this.lsn = ck.lsn;
    this.slotParts = slotParts; // of rows that the checkpoint has replaced, but not deleted
    // A node whose recovery failed (a read error, or code too old for this
    // state) loads again at the next message. Counting on from last time would
    // end the loop below early, and drop acknowledged changes.
    this.logRows = this.logChars = 0;
    this.checkpointParts = ck.parts;
    this.checkpointChars = ck.data.length;
    // Rows follow the checkpoint without gaps; the first slot that holds an
    // older lsn (or nothing) is the end of the log.
    for (let done = false; !done && this.logRows < limits.ring; ) {
      const batch = Array.from({ length: Math.min(32, limits.ring - this.logRows) }, (_, i) => this.lsn + 1 + i);
      for (const row of await Promise.all(batch.map((l) => this.read(slot(l), l)))) {
        if (!row) {
          done = true;
          break;
        }
        const r = decode(row.data) as { s: Record<string, unknown>; e: unknown[] };
        Object.assign(out.sections, r.s);
        out.entries.push(...r.e);
        this.lsn = row.lsn;
        this.logRows++;
        this.logChars += row.data.length;
        this.slotParts = Math.max(this.slotParts, row.parts);
      }
    }
    // Log rows carry no schema of their own: they follow the checkpoint's. New
    // code therefore starts with a new checkpoint.
    this.wantCheckpoint = !sameSig(sig, this.source.sig);
    return out;
  }

  private async read(key: string, lsn: number | null): Promise<Row | null> {
    const first = (await this.storage.get(key)) as Row | undefined;
    if (!first || (lsn !== null && first.lsn !== lsn)) return null;
    const rest = await Promise.all(
      Array.from({ length: first.parts - 1 }, (_, i) => this.storage.get(part(key, i + 1)) as Promise<Row | undefined>),
    );
    for (const r of rest) if (r?.lsn !== first.lsn) throw new Error(`journal: ${key} is torn (storage.write must be atomic)`);
    return { ...first, data: first.data + rest.map((r) => r!.data).join("") };
  }
}

// ---- codec -----------------------------------------------------------------

/**
 * JSON, plus the other values state may hold (it already has to survive
 * structured clone). A string can be split across rows; a cloned object cannot.
 */
const TAG = "\u0000t";

export function encode(v: unknown): string {
  return JSON.stringify(v, function (this: any, k, x) {
    const raw = this[k]; // before Date.prototype.toJSON
    switch (typeof raw) {
      case "undefined": return { [TAG]: "undefined" };
      case "bigint": return { [TAG]: "bigint", v: String(raw) };
      case "number": return Number.isFinite(raw) && !Object.is(raw, -0) ? raw : { [TAG]: "number", v: Object.is(raw, -0) ? "-0" : String(raw) };
      case "function":
      case "symbol": throw new Error(`elastic state cannot hold a ${typeof raw}`);
      case "object":
        if (raw === null || Array.isArray(raw)) return raw;
        // A map key can look like our tag. Tagging it away keeps it data.
        if (Object.hasOwn(raw, TAG)) return { [TAG]: "Object", v: Object.entries(raw) };
        if (raw instanceof Date) return { [TAG]: "Date", v: raw.getTime() };
        if (raw instanceof Map) return { [TAG]: "Map", v: [...raw] };
        if (raw instanceof Set) return { [TAG]: "Set", v: [...raw] };
        if (raw instanceof Uint8Array) return { [TAG]: "Uint8Array", v: [...raw] };
        if (ArrayBuffer.isView(raw) || raw instanceof ArrayBuffer || raw instanceof RegExp) {
          throw new Error(`elastic state cannot hold a ${raw.constructor.name} (use Uint8Array for bytes)`);
        }
    }
    return x;
  });
}

export function decode(s: string): unknown {
  return untag(JSON.parse(s));
}

function untag(x: any): any {
  if (typeof x !== "object" || x === null) return x;
  const t = Array.isArray(x) ? undefined : x[TAG];
  switch (t) {
    case undefined:
      for (const k in x) if (typeof x[k] === "object") x[k] = untag(x[k]);
      return x;
    case "undefined": return undefined;
    case "bigint": return BigInt(x.v);
    case "number": return Number(x.v);
    case "Object": {
      const o = {};
      for (const [k, v] of x.v) put(o, k, untag(v));
      return o;
    }
    case "Date": return new Date(x.v ?? NaN);
    case "Map": return new Map(untag(x.v));
    case "Set": return new Set(untag(x.v));
    case "Uint8Array": return new Uint8Array(x.v);
    default: throw new Error(`journal: unknown tag ${t}`);
  }
}
