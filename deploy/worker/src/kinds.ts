/** What the lab can call: two elastic objects and the plain baseline, behind one signature. */
import { ElasticError } from "@elastic-objects/runtime";
import { elasticClient } from "@elastic-objects/runtime/cloudflare";
import { LOCATION_HINTS, names } from "@elastic-objects/runtime/core";
import { type Env, HOME, LIMITS, runtimeOptions } from "./env.js";
import { Budget, Sale } from "./objects.js";

export type Kind = "sale" | "budget" | "plain";

// One router per isolate, so that what it learns about routes is shared.
let clients: { sale: ReturnType<typeof makeSale>; budget: ReturnType<typeof makeBudget> } | null = null;
const makeSale = (env: Env) => elasticClient(Sale, env.SALES, runtimeOptions(env));
const makeBudget = (env: Env) => elasticClient(Budget, env.BUDGETS, runtimeOptions(env));
export const elastic = (env: Env) => (clients ??= { sale: makeSale(env), budget: makeBudget(env) });

export function client(env: Env, kind: Kind) {
  if (kind !== "sale" && kind !== "budget") throw new ElasticError("bad_argument", `${kind} is not an elastic object`);
  return elastic(env)[kind];
}

/** The plain object lives in the home region, like the first leader. */
export const plain = (env: Env, id: string) => env.PLAIN.get(env.PLAIN.idFromName(id), { locationHint: LOCATION_HINTS[HOME] as DurableObjectLocationHint });

export async function createObject(env: Env, kind: Kind, id: string, params: any): Promise<unknown> {
  const units = kind === "sale" ? params?.tickets : kind === "budget" ? params?.cents : 0;
  if (!(Number.isSafeInteger(units) && units >= 0 && (kind !== "sale" || units <= LIMITS.tickets))) throw new ElasticError("bad_argument", "bad amount");
  if (kind === "sale") return elastic(env).sale.create(id, { tickets: units });
  if (kind === "budget") return elastic(env).budget.create(id, { cents: units });
  await plain(env, id).echo();
  return { created: true };
}

export async function destroyObject(env: Env, kind: Kind, id: string): Promise<{ silent: string[] }> {
  if (kind !== "plain") return client(env, kind).destroy(id);
  await plain(env, id).wipe();
  return { silent: [] };
}

const OPS: Record<Kind, readonly string[]> = { sale: ["stock", "join", "buy", "addTickets", "note"], budget: ["left", "spend", "refill"], plain: ["echo", "bump", "count"] };

/** One call to a method. Fails with an ElasticError, or with what the platform threw. */
export function callMethod(env: Env, kind: Kind, id: string, region: string, op: string, args: unknown, key?: string): Promise<any> {
  if (!OPS[kind]?.includes(op)) throw new ElasticError("unknown_op", `${kind} has no method ${op}`);
  if (kind === "plain") return (plain(env, id) as any)[op]();
  // In v1 `note` does not exist, and says so.
  const f = (client(env, kind).get(id, { region }) as any)[op];
  if (!f) throw new ElasticError("unknown_op", `this build has no method ${op}`);
  return f(args, key ? { key, first: true } : undefined);
}

/** The Durable Object behind a node name, e.g. "Sale:s1/1/copy/eu/0". */
export function node(env: Env, kind: Kind, name: string): any {
  const ns = (kind === "sale" ? env.SALES : env.BUDGETS) as any;
  return ns.get(ns.idFromName(name), { locationHint: LOCATION_HINTS[names.regionOf(name)] });
}
