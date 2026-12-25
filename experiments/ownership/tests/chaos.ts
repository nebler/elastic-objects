/** One random run with faults, checked against the sequential venue. */
import { SimWorld } from "../../../runtime/src/core/sim.js";
import { type Mutant, type State, slots } from "../src/slots.js";
import { type Checked, type Told, check, checkAnswers } from "../src/model.js";
import { Owned, type Result } from "../src/systems.js";
import { type Venue, sections } from "../src/venue.js";
import { World } from "../src/world.js";

export interface ChaosOptions {
  seed: number;
  ms?: number;
  loss?: number;
  dup?: number;
  /** Mean time between crashes; 0: none. */
  crashEveryMs?: number;
  cut?: boolean;
  moveLeader?: boolean;
  skewMs?: number;
  venue?: Partial<Venue>;
  mutant?: Mutant;
  regions?: string[];
  buyersPerSec?: number;
  /** Named groups may cross a block. */
  spans?: boolean;
  retire?: boolean;
  pullEveryMs?: number;
  /** Duplicates arrive up to this much later. */
  lateMs?: number;
  copiesPerRegion?: number;
}

export interface ChaosResult {
  problems: string[];
  told: Told[];
  final: Checked;
  soldAtEnd: number;
  crashes: number;
  midChecks: number;
  dups: number;
  moves: number;
  counts: Record<string, number>;
}

export const SMALL: Venue = { seats: 400, perSection: 100, perRow: 20, perBlock: 10 };

export async function chaos(o: ChaosOptions): Promise<ChaosResult> {
  const v: Venue = { ...SMALL, ...o.venue };
  const regions = o.regions ?? ["us-east", "eu", "asia"];
  const problems: string[] = [];
  const problem = (what: string) => void (problems.length < 50 && problems.push(what));
  let sim: SimWorld | null = null;
  const def = slots({ venue: v, cls: "owner", trace: true, trueNow: () => sim?.clock.t ?? 0, onConflict: problem, mutant: o.mutant });
  const skew = (name: string) => (o.skewMs ? (([...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, o.seed) % (2 * o.skewMs + 1)) - o.skewMs) : 0);
  const w = new World(def, { regions, seed: o.seed, lateMs: o.lateMs, sim: { clockErrorMs: skew } });
  sim = w.sim;
  const { clock, rand } = w.sim;
  const HOLD = 1500;
  const sys = new Owned(w, v, { holdMs: HOLD, mutant: o.mutant, copiesPerRegion: o.copiesPerRegion });
  await w.sim.run(() => sys.start());
  const told: Told[] = [];
  const counts: Record<string, number> = {};
  let open = 0;
  let midChecks = 0;
  const pick = <T>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)]!;

  const waiting = new Map<string, string>();
  const tell = async (op: Told["op"], h: string, seats: number[], p: Promise<Result>): Promise<Result> => {
    const t0 = clock.t;
    waiting.set(h, `${op} since ${Math.round(t0)}`);
    const r = await p;
    waiting.delete(h);
    told.push({
      op, h, t0, t1: clock.t, kind: r.kind, seats: r.kind === "ok" ? r.seats : seats,
      ...(r.kind === "failed" && { ran: w.dup || o.dup ? "unknown" : r.ran }),
      ...(r.kind === "taken" && { seat: r.seat, rev: r.rev }),
    });
    const k = `${op}:${r.kind}${r.kind === "failed" ? `:${r.code}` : ""}`;
    counts[k] = (counts[k] ?? 0) + 1;
    return r;
  };
  let next = 0;
  const buyer = async () => {
    open++;
    const [region, h, n] = [pick(regions), `h${next++}`, 1 + Math.floor(rand() * 4)];
    let r: Result;
    if (rand() < 0.5) r = await tell("hold", h, [], sys.hold(region, h, rand() < 0.2 ? null : Math.floor(rand() * sections(v)), n));
    else {
      const row = Math.floor(rand() * (v.seats / v.perRow)) * v.perRow;
      let at = Math.floor(rand() * (v.perRow - n + 1));
      if (!o.spans) at = Math.min(at, Math.floor(at / v.perBlock) * v.perBlock + v.perBlock - n);
      r = await tell("holdSeats", h, [], sys.holdSeats(region, h, Array.from({ length: n }, (_, i) => row + at + i)));
    }
    if (r.kind === "ok") {
      const { seats, at } = r;
      const x = rand();
      if (x < 0.85) {
        // Some pay close to the end of the hold, or too late.
        await clock.sleep(rand() * HOLD * 1.15);
        for (let k = 0; k < 4; k++) {
          const p = await tell(x < 0.65 ? "pay" : "cancel", h, seats, x < 0.65 ? sys.pay(region, h, seats, at) : sys.cancel(region, h, seats, at));
          if (p.kind === "ok") break;
          // Told "expired", some try again at once: the answer must not change.
          await clock.sleep(p.kind === "expired" ? rand() * 100 : 100 + rand() * 300);
        }
      }
    }
    open--;
  };

  if (sys.copies.length !== regions.length * (o.copiesPerRegion ?? 1)) throw new Error("the copies did not start");

  // ---- the run ----
  w.loss = o.loss ?? 0;
  w.dup = o.dup ?? 0;
  const ms = o.ms ?? 8000;
  const end = clock.t + ms;
  let busy = true;
  const every = (mean: number, f: () => unknown) => {
    void (async () => {
      while (busy) {
        await clock.sleep(-Math.log(1 - rand()) * mean);
        if (busy) await f();
      }
    })();
  };
  every(1000 / (o.buyersPerSec ?? 40), () => void buyer());
  // Blocks change hands all the time, also those with holds that are about to end.
  every(o.pullEveryMs ?? 60, () => void sys.pull(pick(regions), Math.floor((rand() * v.seats) / v.perBlock), pick(sys.copies).name));
  if (o.crashEveryMs) {
    every(o.crashEveryMs, () => {
      const names = [...w.sim.nodes.keys()].filter((x) => !x.includes("/dir/"));
      if (names.length) w.sim.crash(pick(names), rand() < 0.5 ? 0 : rand() * 1500);
    });
  }
  if (o.cut) {
    clock.after(ms * 0.3, () => void w.cut.add(pick(regions)));
    clock.after(ms * 0.65, () => w.cut.clear());
  }
  if (o.moveLeader) every(2500, () => w.sim.client.moveLeader(pick(regions)).catch(() => {}));
  const nodes = () => [...w.sim.nodes].filter(([n]) => !n.includes("/dir/")).map(([name, x]) => ({ name, state: (x as any).state as State }));
  // A copy that has just restarted has only its own unsent writes, and serves nobody until it has heard from the leader.
  const live = () => nodes().filter((x) => Object.keys(x.state.rows).length && !(w.sim.nodes.get(x.name) as any).needSync);
  // What any node knows at any moment is a venue that could have been.
  every(400, () => {
    const all = live();
    if (all.length) {
      const x = pick(all);
      midChecks++;
      check(v, structuredClone(x.state), clock.t, (p) => problem(`at ${Math.round(clock.t)} on ${x.name}: ${p}`));
    }
  });
  const reclaim = () => {
    const lead = [...w.sim.nodes.values()].find((x: any) => x.active && !x.movedTo && x.locked) as any;
    // Not awaited: a leader that crashes in the middle never answers.
    void lead?.locked(async () => lead.active && !lead.movedTo && !lead.gate && lead.compact(1));
  };
  if (o.retire) {
    clock.after(ms * 0.5, async () => {
      const lead = [...w.sim.nodes].find(([n, x]) => n.includes("/leader/") && (x as any).active && !(x as any).movedTo)?.[1] as any;
      const c = sys.copies[0]!;
      if (!lead) return;
      // Under the leader's lock, as its own policy does: it must not meet a handoff.
      await lead.locked(async () => lead.active && !lead.movedTo && lead.retireCopy(c.name));
      await lead.spawnCopy(c.region).catch(() => {});
      await sys.refresh(regions[0]!);
    });
    // A finished copy's blocks go back to the leader. The runtime would do it when it forgets the
    // copy; it has no hook for that, so `compact` does it here, looked at twice a second.
    void (async () => {
      while (clock.t < end + 15_000) {
        await clock.sleep(500);
        reclaim();
      }
    })();
  }
  await w.sim.advance(end - clock.t);
  busy = false;
  w.loss = w.dup = 0;
  w.cut.clear();
  await w.sim.advance(20_000);
  if (open) problem(`at ${Math.round(clock.t)} ${open} buyers have no answer: ${[...waiting].join("; ")}`);

  // ---- everything healed ----
  await w.sim.run(() => sys.refresh(regions[0]!));
  const settle = async () => {
    for (let i = 0; i < 3; i++) await w.sim.run(() => Promise.all(sys.copies.map((c) => w.sim.net.call(c.region, c.name, "flush", {}))));
  };
  await settle();
  const audit = await w.sim.run(() => w.sim.client.audit());
  if (!audit?.consistent) problem(`audit: ${JSON.stringify([audit?.problems, audit?.missing])}`);
  const canon = (s: State) => JSON.stringify([s.rows, s.trace], (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
  const want = canon(audit!.state);
  for (const x of nodes()) if (sys.copies.some((c) => c.name === x.name) && canon(x.state) !== want) problem(`${x.name} differs from the leader after everything has settled`);
  const final = check(v, audit!.state, clock.t, problem);
  checkAnswers(told, final, problem);
  if (final.free + final.held + final.sold !== v.seats) problem("seats do not add up");

  // Every seat that is not sold can still be sold, once: none was lost.
  await w.sim.run(async () => {
    for (let k = 0; ; k++) {
      const region = regions[k % regions.length]!;
      const r = await sys.hold(region, `end${k}`, null, 1);
      if (r.kind === "none") break;
      if (r.kind !== "ok") {
        problem(`at the end: ${JSON.stringify(r)}`);
        break;
      }
      const p = await sys.pay(region, `end${k}`, r.seats, r.at);
      if (p.kind !== "ok") problem(`at the end, pay: ${JSON.stringify(p)}`);
      if (k > v.seats) break;
    }
  });
  await settle();
  const last = check(v, (await w.sim.run(() => w.sim.client.audit()))!.state, clock.t, problem);
  if (last.sold !== v.seats) problem(`${v.seats - last.sold} seats could not be sold at the end`);
  return { problems, told, final, soldAtEnd: last.sold, crashes: w.sim.crashes, midChecks, dups: w.dups, moves: sys.moves.blocks, counts };
}
