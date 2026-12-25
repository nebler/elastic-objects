/** Plain Durable Objects that measure the platform itself: no elastic runtime in the way. */
import { DurableObject } from "cloudflare:workers";
import { LOCATION_HINTS } from "@elastic-objects/runtime/core";
import type { Env } from "./env.js";
import { type Where, whereAmI } from "./where.js";

export function probe(env: Env, region: string, n = 0) {
  return env.PROBE.get(env.PROBE.idFromName(`${region}/${n}`), { locationHint: LOCATION_HINTS[region] as DurableObjectLocationHint });
}

export class ProbeDO extends DurableObject<Env> {
  #where: Promise<Where> | undefined;
  #instance = crypto.randomUUID();

  async where() {
    this.#where ??= whereAmI(this.env);
    return { ...(await this.#where), instance: this.#instance };
  }
  ping() {
    return 1;
  }
  async nap(ms: number) {
    await new Promise((r) => setTimeout(r, ms));
  }

  /** Durable Object to Durable Object: what gossip, borrows and leader moves pay. */
  async rttTo(region: string, n: number) {
    const to = probe(this.env, region, 1);
    await to.ping(); // starts it
    return samples(n, () => to.ping());
  }

  /** One commit as the runtime does it (runtime/src/do.ts): put, then wait for sync(). One at a time. */
  async commits(n: number, bytes: number) {
    const value = "x".repeat(bytes);
    let i = 0;
    return samples(n, async () => {
      void this.ctx.storage.put(`c${i++ % 64}`, value, { allowConcurrency: true });
      await this.ctx.storage.sync();
    });
  }
  async wipe() {
    await this.ctx.storage.deleteAll();
  }
}

/** Sequential samples in whole ms (Workers clocks only advance on I/O), and the mean from the total time. */
export async function samples(n: number, f: () => unknown) {
  const ms: number[] = [];
  const t0 = Date.now();
  for (let i = 0; i < n; i++) {
    const t = Date.now();
    await f();
    ms.push(Date.now() - t);
  }
  return { ms, meanMs: (Date.now() - t0) / n };
}

/** The baseline: one ordinary Durable Object. `echo` finds the message ceiling, `bump` the one with a commit per call. */
export class PlainDO extends DurableObject<Env> {
  #n: number | undefined;
  echo() {
    return 1;
  }
  async bump() {
    this.#n ??= (await this.ctx.storage.get<number>("n")) ?? 0;
    void this.ctx.storage.put("n", ++this.#n, { allowConcurrency: true });
    return this.#n; // the output gate holds the reply until the write is on disk
  }
  async count() {
    return (await this.ctx.storage.get<number>("n")) ?? 0;
  }
  async wipe() {
    this.#n = undefined;
    await this.ctx.storage.deleteAll();
  }
}
