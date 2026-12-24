/**
 * Every failure answers the one question a caller has: did it run?
 *
 *  - ran "no":      nothing happened. Calling again is safe.
 *  - ran "unknown": it may have happened (the answer was lost or late). Call
 *                   again only with the same idempotency key, or for a read.
 */
export type FailureCode =
  | "overloaded" // too much queued work
  | "retired" // the caller's route is stale
  | "unreachable" // a node that had to answer did not
  | "timeout" // the caller's deadline passed
  | "not_found" // the object was never created, or was destroyed
  | "bad_argument" // refused before anything ran
  | "threw" // the object's own code threw; its changes were discarded
  | "unknown_op"
  | "version" // a peer runs newer code than this node can follow
  | "unauthorized"
  | "storage"; // a write to disk failed

export interface Failure {
  ok: false;
  /** Coarse class, kept for older callers. Prefer `code`. */
  reason: "overloaded" | "retired" | "error";
  code: FailureCode;
  ran: "no" | "unknown";
  /** The same call may succeed later, and repeating it cannot do harm. */
  retryable: boolean;
  detail?: string;
  /** Asking another node would give a wrong answer: this one knows of units that nobody else has heard of. */
  here?: true;
}

const TRANSIENT = new Set<FailureCode>(["overloaded", "retired", "unreachable", "timeout", "version", "storage"]);

export function failure(code: FailureCode, ran: "no" | "unknown", detail?: string, retryable = ran === "no" && TRANSIENT.has(code)): Failure {
  const reason = code === "overloaded" || code === "retired" ? code : "error";
  return { ok: false, reason, code, ran, retryable, ...(detail === undefined ? {} : { detail }) };
}

/**
 * Thrown by nodes and by the client's admin calls. RPC layers drop custom
 * properties of errors, so the code travels in the message too.
 */
export class ElasticError extends Error {
  constructor(
    readonly code: FailureCode,
    readonly detail: string,
    /** Did the call run? "no": nothing happened. "unknown": it may have. */
    readonly ran: "no" | "unknown" = "no",
    /** The same call may succeed later, and repeating it (with its key, if it had one) cannot do harm. */
    readonly retryable: boolean = ran === "no" && TRANSIENT.has(code),
  ) {
    super(`[elastic:${code}:${ran}] ${detail}`);
    this.name = "ElasticError";
  }

  /** Recognise an ElasticError that crossed an RPC boundary. */
  static from(e: unknown): ElasticError | null {
    if (e instanceof ElasticError) return e;
    const m = /\[elastic:([a-z_]+):(no|unknown)\] ([^]*)/.exec(String((e as any)?.message ?? e));
    return m ? new ElasticError(m[1] as FailureCode, m[3]!, m[2] as "no" | "unknown") : null;
  }
}

/** What a failed message means for the op it carried. Anything unrecognised may have run. */
export function failureOf(e: unknown): Failure {
  const x = ElasticError.from(e);
  if (x) return failure(x.code, x.ran, x.message);
  return failure("unreachable", (e as any)?.ran === "no" ? "no" : "unknown", String(e));
}
