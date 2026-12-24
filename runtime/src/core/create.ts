/** Creation parameters are checked before anything is created or replaced. */
import { ElasticError } from "./errors.js";
import { quantity } from "./escrow.js";
import { detach } from "./guard.js";
import type { Schema } from "./schema.js";

/** The first delta and the first tokens of an object. Throws "bad_argument" if the parameters do not make one. */
export function firstState(schema: Schema, params: unknown): { delta: unknown; total: number } {
  const { def } = schema;
  try {
    const p = detach(params);
    const made = def.init?.(p);
    const delta = made === undefined ? undefined : schema.sparse(detach(made));
    if (delta !== undefined) schema.check(delta);
    return { delta, total: def.escrow ? quantity(def.escrow.total(p), "the number of units to start with", 0) : 0 };
  } catch (e) {
    const x = ElasticError.from(e);
    throw x?.code === "bad_argument" ? x : new ElasticError("bad_argument", `these parameters cannot create ${def.name}: ${e}`);
  }
}
