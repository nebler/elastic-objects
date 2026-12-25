/** The runtime's simulator with regions that can be cut off or lost, and an object whose every promise can be checked from outside. */
import type { ElasticClient } from "../build/src/core/client.js";
import { Copy } from "../build/src/core/copy.js";
import { defineElastic, settled } from "../build/src/core/elastic.js";
import { counter, log, quantity, register } from "../build/src/core/fields.js";
import { Leader } from "../build/src/core/leader.js";
import { type Config, type DeepPartial, type Net, type Outcome, names } from "../build/src/core/node.js";
import { type SimOptions, SimWorld } from "../build/src/core/sim.js";

export const REGIONS = ["us-east", "us-west", "eu", "asia", "sa"];
export const VAULTS = ["us-east", "us-west", "eu"];

export const Budget = defineElastic({
  name: "Budget",
  state: { units: quantity(), n: register(0), spends: log<{ unit: number; id: string }>(), bumps: log<{ n: number; id: string }>(), hits: counter() },
  create: (s, { units }: { units: number }) => s.units.put(units),
  methods: ({ read, merge, exclusive }) => ({
    spend: merge((s, { id }: { id: string }) => {
      const t = s.units.take(1);
      if (!t) return { none: true } as const;
      s.spends.append({ unit: t.first, id });
      return { unit: t.first } as const;
    }),
    hit: merge((s, _: { id: string }) => s.hits.add(1)),
    bump: exclusive((s, { id }: { id: string }) => {
      const n = s.n.value() + 1;
      s.n.set(n);
      s.bumps.append({ n, id });
      return n;
    }),
    /** Exclusive, and refuses: writes nothing, so no write proves that the leader still led. */
    refuse: exclusive((s, _: { id: string }): number => {
      throw new Error(`n=${s.n.value()}`);
    }),
    look: read((s) => s.n.peek()),
  }),
});
export const finalState = (state: unknown) => {
  const v = settled(Budget, state);
  return { n: v.n.value() as number, spends: v.spends.value() as readonly { unit: number; id: string }[], bumps: v.bumps.value() as readonly { n: number; id: string }[], hits: v.hits.value() as number };
};

export interface Options extends SimOptions {
  /** Repeat a message this much later, or not. */
  dup?: (m: { to: string; method: string; args: any }) => number | null;
}

export class World extends SimWorld {
  readonly cut = new Set<string>();
  /** Nodes that are gone for ever, with their disks. */
  readonly dead = new Set<string>();
  readonly routers: Record<string, ElasticClient> = {};
  readonly traffic: Record<string, number> = {};

  constructor(o: Options = {}) {
    super(Budget.core, o);
    const inner = this.net;
    const blocked = (a: string, b: string) => a !== b && (this.cut.has(a) || this.cut.has(b));
    const net: Net = {
      call: async (from, to, method, args) => {
        const there = names.regionOf(to);
        this.traffic[method] = (this.traffic[method] ?? 0) + 1;
        // Into a partition a call hangs: the caller only has its deadline.
        if (blocked(from, there)) return new Promise<never>(() => {});
        const again = o.dup?.({ to, method, args });
        if (again != null) {
          const copy = structuredClone(args);
          void this.clock.sleep(again).then(() => (blocked(from, there) ? null : inner.call(from, to, method, copy))).catch(() => {});
        }
        const r = await inner.call(from, to, method, args);
        return blocked(from, there) ? new Promise<never>(() => {}) : (r as any);
      },
    };
    (this as any).net = net;
    for (const r of REGIONS) this.routers[r] = this.router({ net });
    (this as any).client = this.routers[this.config.home];
  }

  /** A new router with an empty cache, whose admin calls come from `region` and not from the home region. */
  fresh(region: string): ElasticClient {
    const { net } = this;
    return this.router({ net: { call: (from, to, m, a) => net.call(from === this.config.home ? region : from, to, m, a) } });
  }

  override restart(name: string) {
    if (!this.dead.has(name)) super.restart(name);
  }
  override node(name: string) {
    if (this.dead.has(name)) throw new Error(`sim: ${name} is gone`);
    return super.node(name);
  }

  /** The region is gone, and everything stored there. */
  destroyRegion(region: string) {
    this.cut.add(region);
    for (const n of [...this.nodes.keys()]) if (names.regionOf(n) === region) this.dead.add(n), this.crash(n);
  }

  leaders(): Leader[] {
    return [...this.nodes.values()].filter((x): x is Leader => x instanceof Leader && (x as any).active && !(x as any).movedTo && !(x as any).retired);
  }
  /** Leaders that would answer without asking anybody. */
  leased(): Leader[] {
    return this.leaders().filter((l) => (l as any).deps.quorum?.valid());
  }
  /** The leader with the highest generation. */
  leader(): Leader {
    return this.leaders().sort((a, b) => names.parse(b.name).gen - names.parse(a.name).gen)[0]!;
  }
  copies(region?: string): Copy[] {
    return [...this.nodes.values()].filter((x): x is Copy => x instanceof Copy && !(x as any).retired && (x as any).ready && (!region || x.region === region));
  }
  call(region: string, op: string, id: string, o: { key?: string; first?: boolean; timeoutMs?: number } = {}): Promise<Outcome> {
    return this.routers[region]!.call(region, op, { id }, o);
  }
}

export const failover = (over: Partial<Config["failover"]> = {}) => ({ vaults: VAULTS, ...over });
export const world = (seed: number, config: DeepPartial<Config> = {}, o: Options = {}) =>
  new World({ seed, ...o, config: { retireAfterMs: 1e9, failover: failover(), ...config } });

interface Bump {
  n: number;
  start: number;
  end: number;
}

/** What clients were told, checked as it happens and against the final state. */
export class Witness {
  problems: string[] = [];
  acked = { spend: 0, bump: 0, refuse: 0, look: 0, hit: 0 } as Record<string, number>;
  failed = { no: 0, unknown: 0 };
  none = 0;
  units = new Map<number, string>();
  bumps: Bump[] = [];
  bumpIds = new Map<string, number>();
  private sent = 0;
  private stop = false;

  constructor(readonly w: World, private slack = 1.12) {}

  /** Highest `n` that was acknowledged before `t`. */
  private before(t: number) {
    let max = 0;
    for (const b of this.bumps) if (b.end < t) max = Math.max(max, b.n);
    return max;
  }

  async call(region: string, op: string, o: { keyed?: boolean } = {}): Promise<Outcome> {
    const { w } = this;
    const id = `${op}${++this.sent}`;
    const start = w.clock.now();
    const out = await w.call(region, op, id, o.keyed ? { key: id, first: w.rand() < 0.5 } : {});
    const end = w.clock.now();
    const value = out.ok ? (out.value as any) : undefined;
    if (!out.ok && op === "refuse" && out.code === "threw") {
      this.acked.refuse!++;
      const n = Number(/n=(\d+)/.exec(out.detail!)![1]);
      if (n < this.before(start)) this.problems.push(`stale refusal at ${start.toFixed(0)}: n=${n}, but ${this.before(start)} was acknowledged before the call`);
    } else if (!out.ok) this.failed[out.ran]++;
    else {
      this.acked[op]!++;
      if (op === "spend" && value.none) this.none++;
      else if (op === "spend") {
        if (this.units.has(value.unit)) this.problems.push(`unit ${value.unit} was sold to ${this.units.get(value.unit)} and ${id}`);
        this.units.set(value.unit, id);
      }
      if (op === "bump") {
        if (this.bumps.some((b) => b.n === value)) this.problems.push(`bump answered ${value} twice`);
        if (value <= this.before(start)) this.problems.push(`bump went back to ${value} after ${this.before(start)}`);
        this.bumps.push({ n: value, start, end });
        this.bumpIds.set(id, value);
      }
      if (op === "look") {
        const bound = this.before(start - out.stalenessMs! * this.slack - 1);
        if (value < bound) this.problems.push(`read at ${start.toFixed(0)} says at most ${out.stalenessMs} ms old and n=${value}, but ${bound} was acknowledged before that`);
      }
    }
    return out;
  }

  /** Never two leaders that would answer on their own. */
  async watch() {
    while (!this.stop) {
      const l = this.w.leased();
      if (l.length > 1) this.problems.push(`${l.map((x) => x.name).join(" and ")} both hold a lease at ${this.w.clock.now().toFixed(0)}`);
      await this.w.clock.sleep(7);
    }
  }

  /** After everything has healed: what is stored agrees with what was said. */
  async finish(units: number, o: { gone?: boolean } = {}) {
    this.stop = true;
    const { w, problems } = this;
    let a = await w.client.audit();
    for (let i = 0; i < 20 && !a!.consistent && !a!.problems.length; i++) await w.clock.sleep(2000), (a = await w.client.audit());
    if (!a!.consistent) problems.push(`audit: missing ${a!.missing}; ${a!.problems.join("; ")}`);
    const s = finalState(a!.state);
    const sold = new Map(s.spends.map((x) => [x.unit, x.id]));
    if (sold.size !== s.spends.length) problems.push("a unit is in the state twice");
    if (new Set(s.spends.map((x) => x.id)).size !== s.spends.length) problems.push("a keyed spend ran twice");
    if (new Set(s.bumps.map((x) => x.id)).size !== s.bumps.length) problems.push("a keyed bump ran twice");
    for (const [u, id] of this.units) if (sold.get(u) !== id) problems.push(`the acknowledged spend ${id} of unit ${u} is lost`);
    const byId = new Map(s.bumps.map((x) => [x.id, x.n]));
    for (const [id, n] of this.bumpIds) if (byId.get(id) !== n) problems.push(`the acknowledged ${id} = ${n} is lost`);
    if (s.n !== s.bumps.length) problems.push(`n is ${s.n} after ${s.bumps.length} bumps`);
    if (s.hits < this.acked.hit!) problems.push(`${this.acked.hit} hits were acknowledged and ${s.hits} are there`);
    const held = a!.pool + Object.values(a!.shares).reduce((x, y) => x + y, 0);
    if (a!.minted !== units || held + a!.spent !== units || a!.spent !== s.spends.length) problems.push(`${units} units: ${held} held, ${a!.spent} spent, ${s.spends.length} in the state`);
    return { audit: a!, state: s, held };
  }
}
