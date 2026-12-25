/** The API for callers: `get(id, { region }).method(args)`, typed from the definition. */
import type { CallOptions, ElasticClient } from "./client.js";
import type { Elastic, Method, Methods } from "./elastic.js";
import { settled } from "./elastic.js";
import { ElasticError, type Failure } from "./errors.js";
import type { Shape, View } from "./fields.js";
import type { Audit, PoolAudit } from "./leader.js";

type Call<A, R> = unknown extends A ? (args?: undefined, opts?: CallOptions) => Promise<R> : (args: A, opts?: CallOptions) => Promise<R>;
/** The object as its callers see it. Every method throws an `ElasticError`, whose `ran` says whether the call ran. */
export type Stub<M extends Methods> = { readonly [K in keyof M]: M[K] extends Method<any, infer A, infer R> ? Call<A, R> : never };

export interface Client<S extends Shape, P, M extends Methods> {
  /** Make the object unless it exists. Safe to repeat and to race: an existing object is left alone. */
  create(id: string, params: P): Promise<{ created: boolean }>;
  /** Nothing is sent. `region` is where the caller is: it decides which copy answers. */
  get(id: string, from: { region: string }): Stub<M>;
  /**
   * Remove the object and its data. Once this returns, no call to it is
   * acknowledged any more, except perhaps by the nodes listed in `silent`,
   * which could not be reached. What they accept is lost.
   */
  destroy(id: string): Promise<{ destroyed: boolean; silent: string[] }>;
  /** Operations and diagnostics. Not for the request path, and not part of the contract. */
  admin(id: string): Admin<S, P>;
}

export interface ObjectAudit<S extends Shape> {
  /** The state with every copy's writes in it. */
  state: View<S, "settled">;
  /** Where the units of each quantity are. */
  quantities: { [name: string]: PoolAudit };
  /** One consistent snapshot, and every unit is in exactly one place. If false, `missing` and `problems` say why. */
  consistent: boolean;
  missing: string[];
  problems: string[];
}

export interface Admin<S extends Shape, P> {
  /** A consistent snapshot of the state and of every unit. Calls at the leader pause while it is taken. Null: no such object. */
  audit(): Promise<ObjectAudit<S> | null>;
  /** What the leader reports, and what this router measured. */
  stats(): ReturnType<ElasticClient["stats"]>;
  topology(): ReturnType<ElasticClient["topology"]>;
  moveLeader(region: string): Promise<void>;
  /** Erase the object, if there is one, and start it again. `silent`: as for `destroy`, nodes of the old object that did not confirm that they stopped. */
  reset(params: P): Promise<{ silent: string[] }>;
}

/** Give a router the types of a definition. Hosts call this; applications get the result from `elasticClient`. */
export function typedClient<S extends Shape, P, M extends Methods>(def: Elastic<S, P, M>, router: ElasticClient): Client<S, P, M> {
  const methods = Object.keys(def.methods);
  const of = (id: string) => {
    if (typeof id !== "string" || id === "") throw new ElasticError("bad_argument", "an object id is a non-empty string");
    return router.get(id);
  };
  return {
    create: async (id, params) => ({ created: (await of(id).create(params)).created }),
    destroy: async (id) => of(id).destroy(),
    get(id, { region }) {
      const object = of(id);
      const call = async (op: string, args: unknown, opts?: CallOptions) => {
        const out = await object.call(region, op, args, opts);
        if (out.ok) return out.value;
        throw thrown(out);
      };
      return Object.freeze(Object.fromEntries(methods.map((m) => [m, (args?: unknown, opts?: CallOptions) => call(m, args, opts)]))) as Stub<M>;
    },
    admin(id) {
      const object = of(id);
      return {
        async audit() {
          const a = await object.audit();
          if (!a) return null;
          const { state, pools, consistent, missing, problems }: Audit = a;
          return { state: settled(def, state), quantities: pools, consistent, missing, problems };
        },
        stats: () => object.stats(),
        topology: () => object.topology(true),
        moveLeader: (region) => object.moveLeader(region),
        reset: (params) => object.reset(params),
      };
    },
  };
}

function thrown(f: Failure): ElasticError {
  // The detail of a failure that came from another node repeats code and `ran`.
  const detail = f.detail === undefined ? "" : (ElasticError.from(f.detail)?.detail ?? f.detail);
  return new ElasticError(f.code, detail, f.ran, f.retryable);
}
