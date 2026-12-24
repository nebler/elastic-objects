/** Creation parameters are checked before anything is created or replaced. */
import { ElasticError } from "./errors.js";
import { Till } from "./escrow.js";
import { detach } from "./guard.js";
import type { Schema } from "./schema.js";

/** The first delta and the first units of an object. Throws "bad_argument" if the parameters do not make one. */
export function firstState(schema: Schema, params: unknown): { delta: unknown; puts: ReadonlyMap<string, number> } {
  const { def } = schema;
  // Nothing exists yet, so there is nothing to take.
  const till = new Till({ count: () => 0, peek: () => [], room: () => Number.MAX_SAFE_INTEGER, leased: () => true }, { get: () => 0 });
  try {
    const made = def.init(detach(params), till);
    const delta = made === undefined ? undefined : schema.sparse(detach(made));
    if (delta !== undefined) schema.check(delta);
    return { delta, puts: till.puts };
  } catch (e) {
    const x = ElasticError.from(e);
    throw x?.code === "bad_argument" ? x : new ElasticError("bad_argument", `these parameters cannot create ${def.name}: ${e}`);
  } finally {
    till.close();
  }
}
