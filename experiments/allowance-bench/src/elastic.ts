/** E. The runtime of this repository, unmodified, in its own simulator. */
import type { Config, DeepPartial, Net } from "@rt/core/node.js";
import { names } from "@rt/core/node.js";
import type { ElasticClient } from "@rt/core/client.js";
import type { Region } from "@rt/core/regions.js";
import { SimClock, SimWorld } from "@rt/core/sim.js";
import type { ElasticDef } from "@rt/core/define.js";
import { Allowance } from "./allowance.js";
import { type Budget, PARTITION_TIMEOUT_MS, REGIONS, type Request, type System, type Usage, type Verdict } from "./world.js";

/** SimWorld with partitions, and with a meter on every node's timer. */
class Cloud extends SimWorld {
  crossMessages = 0;
  readonly routers: Record<Region, ElasticClient>;
  private up = new Map<string, { since: number | null; ms: number; alarmMs: number; keep: boolean }>();
  /** Messages to nodes that held no timer: each keeps its object up for a few ms. */
  private brief = 0;

  constructor(
    def: ElasticDef,
    seed: number,
    config: DeepPartial<Config>,
    clock: SimClock,
    private cut: Set<Region>,
  ) {
    super(def, { seed, config });
    (this as any).clock = clock;
    const inner = this.net;
    const net: Net = {
      call: async (from, to, method, args) => {
        const there = names.regionOf(to);
        if (from !== there) this.crossMessages++;
        const lost = async () => {
          await clock.sleep(PARTITION_TIMEOUT_MS);
          throw new Error("partition");
        };
        if (this.blocked(from, there)) {
          this.messages++;
          return lost();
        }
        if (this.up.get(to)?.since == null) this.brief++;
        const res = await inner.call(from, to, method, args);
        if (this.blocked(from, there)) return lost();
        return res as any;
      },
    };
    (this as any).net = net;
    this.routers = Object.fromEntries(REGIONS.map((r) => [r, this.router({ clock })]));
    (this as any).client = this.router({ clock });
  }

  private blocked(a: Region, b: Region) {
    return a !== b && (this.cut.has(a) || this.cut.has(b));
  }

  override node(name: string) {
    const fresh = !this.nodes.has(name);
    const n = super.node(name) as any;
    if (!fresh) return n;
    const deps = n.deps;
    const owner = Object.hasOwn(deps, "setTick") ? deps : Object.getPrototypeOf(deps);
    const set = owner.setTick;
    const m = { since: null as number | null, ms: 0, alarmMs: 0, keep: false };
    this.up.set(name, m);
    owner.setTick = (ms: number | null, keepAlive = true) => {
      this.close(m);
      if (ms !== null) [m.since, m.keep] = [this.clock.now(), keepAlive];
      set(ms, keepAlive);
    };
    return n;
  }

  private close(m: { since: number | null; ms: number; alarmMs: number; keep: boolean }) {
    if (m.since === null) return;
    const ms = this.clock.now() - m.since;
    m.ms += ms;
    if (m.keep) m.alarmMs += ms;
    m.since = null;
  }

  usage(): Usage {
    let [ms, alarmMs] = [0, 0];
    for (const m of this.up.values()) {
      const open = m.since;
      this.close(m);
      if (open !== null) m.since = this.clock.now();
      ms += m.ms;
      alarmMs += m.alarmMs;
    }
    return { messages: this.messages, crossMessages: this.crossMessages, rows: this.storage.rows, activeMs: ms + 3 * this.brief, alarms: Math.floor(alarmMs / 5000) };
  }
}

/** Which object to run, and how to call it. */
export interface Dialect {
  def: ElasticDef;
  params(b: Budget): unknown;
  reserve(r: Request): { op: string; args: unknown; key?: string };
  /** Whether the answer to `reserve` is a yes. `threw`: the error of a method that threw. */
  admitted(out: { value?: unknown; threw?: string }): Verdict;
  settle(r: Request, reserved: unknown): { op: string; args: unknown } | null;
  /** False: ask again. */
  settled(value: unknown): boolean;
}

export const plain: Dialect = {
  def: Allowance.core,
  params: (b) => ({ units: b.units }),
  reserve: (r) => ({ op: "reserve", args: { units: r.est } }),
  admitted: (o) => (o.threw !== undefined ? "error" : o.value === true ? "ok" : "refused"),
  settle: (r) => (r.est === r.actual ? null : { op: "settle", args: { held: r.est, cost: r.actual } }),
  settled: () => true,
};

export interface ElasticOptions {
  dialect?: Dialect;
  /** "us-east": as shipped, one home for all objects. "nearest": each budget's object starts where its traffic is, like a plain object would. */
  home?: "us-east" | "nearest";
  config?: DeepPartial<Config>;
}

export class ElasticSystem implements System {
  readonly clock = new SimClock();
  readonly cut = new Set<Region>();
  readonly clouds = new Map<Region, Cloud>();
  private where = new Map<string, Region>();

  constructor(
    private seed: number,
    private opts: ElasticOptions = {},
  ) {}

  private cloud(home: Region) {
    let c = this.clouds.get(home);
    if (!c) this.clouds.set(home, (c = new Cloud((this.opts.dialect ?? plain).def, this.seed, { ...this.opts.config, home }, this.clock, this.cut)));
    return c;
  }

  async start(budgets: Budget[]) {
    await Promise.all(
      budgets.map(async (b) => {
        const home = this.opts.home === "nearest" ? b.home : "us-east";
        this.where.set(b.key, home);
        await this.cloud(home).client.get(b.key).create((this.opts.dialect ?? plain).params(b));
      }),
    );
  }

  private call(r: Request, op: string, args: unknown, key?: string) {
    return this.cloud(this.where.get(r.key)!).routers[r.region]!.get(r.key).call(r.region, op, args, key ? { key, first: true } : {});
  }

  private holds = new Map<number, unknown>();

  async reserve(r: Request): Promise<Verdict> {
    const d = this.opts.dialect ?? plain;
    const { op, args, key } = d.reserve(r);
    const out = (await this.call(r, op, args, key)) as { ok: boolean; value?: unknown; code?: string; detail?: string };
    if (!out.ok && out.code !== "threw") return "error";
    const v = d.admitted(out.ok ? { value: out.value } : { threw: String(out.detail) });
    if (v === "ok") this.holds.set(r.id, out.value);
    return v;
  }

  async settle(r: Request) {
    const d = this.opts.dialect ?? plain;
    const s = d.settle(r, this.holds.get(r.id));
    this.holds.delete(r.id);
    if (!s) return;
    for (let wait = 100; ; wait = Math.min(2000, wait * 2)) {
      const out = (await this.call(r, s.op, s.args)) as { ok: boolean; value?: unknown; ran?: string };
      if (out.ok && d.settled(out.value)) return;
      if (!out.ok && out.ran !== "no" && d === plain) {
        this.unsure++; // repeating it could give the units back twice
        return;
      }
      await this.clock.sleep(wait);
    }
  }
  /** Settlements whose fate the caller does not know. */
  unsure = 0;

  usage(): Usage {
    const all = [...this.clouds.values()].map((c) => c.usage());
    const sum = (f: (u: Usage) => number) => all.reduce((s, u) => s + f(u), 0);
    return { messages: sum((u) => u.messages), crossMessages: sum((u) => u.crossMessages), rows: sum((u) => u.rows), activeMs: sum((u) => u.activeMs), alarms: sum((u) => u.alarms) };
  }
}
