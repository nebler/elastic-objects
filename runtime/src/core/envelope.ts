/**
 * What every message carries besides its arguments, under the key `$`:
 * the protocol version, the sender's state schema, and proof that the sender
 * belongs to the object (when the host configured a secret).
 */
import { ElasticError } from "./errors.js";
import type { Sig } from "./schema.js";

/** Raise it when a node must not talk to nodes that run older runtime code. */
export const PROTOCOL = 2;

export interface Meta {
  p?: number;
  s?: Sig;
  a?: string;
}

/** The first secret signs, all of them are accepted: add the new one last, deploy, then put it first. */
export type Secret = string | string[];

export function seal(args: unknown, meta: Meta): Record<string, unknown> {
  return { ...(args as object), $: meta };
}

export function open(args: any): { msg: any; meta: Meta } {
  if (typeof args !== "object" || args === null || !Object.hasOwn(args, "$")) return { msg: args, meta: {} };
  const { $, ...msg } = args;
  return { msg, meta: $ ?? {} };
}

export const tokenOf = (secret: Secret | undefined) => (Array.isArray(secret) ? secret[0] : secret);

/** Refuse a message from outside the object, or from newer runtime code. It has not run. */
export function admit(meta: Meta, secret: Secret | undefined): void {
  const accepted = secret === undefined ? [] : [secret].flat();
  if (secret !== undefined && !accepted.some((s) => s.length > 0 && same(s, meta.a))) {
    throw new ElasticError("unauthorized", "message without a valid secret");
  }
  if ((meta.p ?? PROTOCOL) > PROTOCOL) throw new ElasticError("version", `protocol ${meta.p}, this node speaks ${PROTOCOL}`);
}

/** Compares in time that does not depend on where the strings differ. */
function same(a: string, b: unknown): boolean {
  if (typeof b !== "string" || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
