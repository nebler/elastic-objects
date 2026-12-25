/** Allowances in the runtime's simulator, with faults, and a record of what was really spent. */
import { DEFAULT_REGIONS } from "../../../runtime/src/index.js";
import { SimWorld, type SimOptions } from "../../../runtime/src/core/sim.js";
import { typedClient } from "../../../runtime/src/core/typed.js";
import { Allowance, type CreateParams, type Entry } from "../src/allowance.js";
import { reconcile } from "../src/reconcile.js";
import { AllowanceService } from "../src/service.js";

export const REGIONS = DEFAULT_REGIONS;
/** Copies everywhere from the first calls on, and no leader moves unless a test asks. */
export const STEADY: SimOptions["config"] = { spawnOpsPerSec: 0.5, retireAfterMs: 1e12, leaderMinOpsPerSec: 1e9 };

export function world(opts: SimOptions = {}) {
  const w = new SimWorld(Allowance.core, { ...opts, config: { ...STEADY, ...opts.config } });
  const objects = typedClient(Allowance, w.client);
  let n = 0;
  const services = REGIONS.map((region) => new AllowanceService({ objects, region, sleep: (ms) => w.clock.sleep(ms), now: () => w.clock.now(), token: () => `t${++n}` }));
  return {
    w,
    objects,
    sleep: (ms: number) => w.clock.sleep(ms),
    service: (i: number) => services[i % REGIONS.length]!,
    create: (id: string, p: CreateParams) => objects.create(id, { now: w.clock.now(), ...p }),
    /** One small call from every region, until each has its copy. */
    async warm(id: string) {
      for (let k = 0; k < 60; k++) {
        await Promise.all(REGIONS.map((region) => objects.get(id, { region }).status({})));
        await w.clock.sleep(50);
      }
    },
    async books(id: string, exported: Entry[] = []) {
      const a = (await objects.admin(id).audit())!;
      return reconcile(a, exported);
    },
  };
}
