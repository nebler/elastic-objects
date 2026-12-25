/**
 * Version skew. During a rolling deploy, nodes of one object run different
 * code. An old `join` ignores a field it does not know, so a delta that
 * carries one must never be acknowledged by an old node: the write would be
 * gone, although a client was told it is safe.
 *
 * Every message and every checkpoint says which schema its sender runs: the
 * author's `version`, and the names and kinds of the top-level state fields. A node
 *
 *  - reads anything from the same or an older schema (missing fields are
 *    filled in; if the version is older `migrate` runs, and may drop or rename
 *    fields);
 *  - refuses state or deltas with a newer version, or with content in a field
 *    it does not know. The sender keeps them until the receiver is upgraded.
 */
import type { ElasticDef } from "./define.js";
import { ElasticError } from "./errors.js";

export interface Sig {
  v: number;
  /** Top-level field names, or null if the state is not a plain record. */
  f: string[] | null;
  /** What each field is, for objects made of typed fields. */
  k?: Record<string, string>;
}

const isRecord = (x: unknown): x is Record<string, unknown> =>
  typeof x === "object" && x !== null && (Object.getPrototypeOf(x) === Object.prototype || Object.getPrototypeOf(x) === null);

function isEmpty(v: unknown): boolean {
  if (typeof v !== "object" || v === null) return !v;
  if (v instanceof Map || v instanceof Set) return v.size === 0;
  if (Array.isArray(v)) return v.length === 0;
  return isRecord(v) && Object.keys(v).length === 0;
}

export class Schema {
  readonly sig: Sig;
  private known: Set<string>;

  constructor(readonly def: ElasticDef) {
    const bottom = def.state();
    this.sig = { v: def.version ?? 1, f: isRecord(bottom) ? Object.keys(bottom).sort() : null, ...(def.kinds && { k: def.kinds }) };
    this.known = new Set(this.sig.f);
  }

  /** `join`, with fields the delta left out taken from the empty state. */
  join(into: any, delta: any): any {
    return this.def.join(into, this.fill(delta));
  }

  fill(x: any): any {
    if (!this.sig.f || !isRecord(x)) return x;
    let bottom: any;
    let out = x;
    for (const k of this.sig.f) {
      if (Object.hasOwn(x, k)) continue;
      if (out === x) [out, bottom] = [{ ...x }, this.def.state()];
      out[k] = bottom[k];
    }
    return out;
  }

  /** Throws if joining `delta` would throw, without touching real state. */
  check(delta: any): void {
    this.join(this.def.state(), delta);
  }

  /** Drop top-level fields that say nothing, so a peer without them can still take the rest. */
  sparse(x: any): any {
    if (!this.sig.f || !isRecord(x)) return x;
    const bottom = this.def.state() as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(x)) {
      const same = this.known.has(k) && (Object.is(x[k], bottom[k]) || (typeof bottom[k] === "object" && isEmpty(bottom[k]) && isEmpty(x[k])));
      if (!same) out[k] = x[k];
    }
    return out;
  }

  /** Why this node must not take `x` from a peer with schema `from`, or null if it may. */
  refuses(x: any, from: Sig | undefined): string | null {
    if (!from || from === this.sig) return null;
    const clash = this.clash(from);
    if (clash) return clash;
    if (from.v > this.sig.v) return `state version ${from.v}, this node has ${this.sig.v}`;
    const lost = this.lost(x, from);
    if (from.v < this.sig.v && this.def.migrate) {
      // A higher version may drop or rename fields: `migrate` says where their
      // content went. A typed definition lists them, so nothing is dropped by
      // surprise, e.g. because a deploy skipped the version that renamed it.
      const gone = this.def.removed ? lost.filter((f) => !this.def.removed!.includes(f) && !Object.values(this.def.renamed ?? {}).some((was) => was.includes(f))) : [];
      return gone.length ? `state field ${gone.join(", ")} of version ${from.v} is neither in \`renamed\` nor in \`removed\`` : null;
    }
    return lost.length ? `unknown state field ${lost.join(", ")}` : null;
  }

  /** A field that is one kind of data here and another at the peer. Joining the two would garble both. */
  private clash(from: Sig): string | null {
    const mine = this.sig.k;
    if (!mine || !from.k) return null;
    for (const f of Object.keys(mine)) {
      const old = (from.v < this.sig.v && this.def.renamed?.[f]?.find((was) => Object.hasOwn(from.k!, was))) || f;
      if (Object.hasOwn(from.k, old) && from.k[old] !== mine[f]) return `field ${f} is a ${mine[f]} here and ${old} a ${from.k[old]} there; a field cannot change its kind, so give the new one another name`;
    }
    return null;
  }

  /** Fields of `x` that the peer declares and this node does not know. */
  private lost(x: any, from: Sig): string[] {
    if (!from.f || !this.sig.f || !isRecord(x)) return [];
    return from.f.filter((k) => !this.known.has(k) && Object.hasOwn(x, k) && !isEmpty(x[k]));
  }

  /** Bring `x`, which `refuses` let through, to this node's schema. */
  adopt(x: any, from: Sig | undefined): any {
    if (x === undefined || x === null) return x; // nothing was said, e.g. in a heartbeat
    const clash = from && this.clash(from);
    if (clash) throw new ElasticError("version", clash);
    if (from && from.v < this.sig.v && this.def.migrate) x = this.def.migrate(x, from.v);
    return this.fill(x);
  }

  /** Split a delta into what `peer` can take now and what must wait for its upgrade. */
  split(delta: any, peer: Sig | undefined): { now: any; later: any } {
    if (!peer || delta === null || delta === undefined) return { now: delta, later: null };
    if (peer.v < this.sig.v || this.clash(peer)) return { now: null, later: delta };
    // A newer peer knows our fields, also those that it has renamed or removed. Without them it would see half a write.
    if (peer.v > this.sig.v) return { now: delta, later: null };
    if (!peer.f || !this.sig.f || !isRecord(delta)) return { now: delta, later: null };
    const theirs = new Set(peer.f);
    const wait = Object.keys(delta).filter((k) => this.known.has(k) && !theirs.has(k) && !isEmpty(delta[k]));
    if (!wait.length) return { now: delta, later: null };
    const now = { ...delta };
    const later: Record<string, unknown> = {};
    for (const k of wait) {
      later[k] = delta[k];
      delete now[k];
    }
    return { now: Object.keys(now).length ? now : null, later };
  }

  /** For recovery: a node must not start on state it would damage. */
  mustRead(xs: any[], from: Sig | undefined): void {
    for (const x of xs) {
      const why = this.refuses(x, from);
      if (!why) continue;
      if (this.clash(from!)) throw new ElasticError("version", why);
      const fix = from!.v < this.sig.v ? (this.def.migrate ? "the definition does not say what became of a field" : "version was raised without a migrate") : "this code is older than the stored state, or drops a field without raising version";
      throw new ElasticError("version", `${fix} (${why}); deploy code that can read it`);
    }
  }
}

export const sameSig = (a: Sig | undefined, b: Sig | undefined) => JSON.stringify(a) === JSON.stringify(b);
