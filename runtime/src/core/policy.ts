/**
 * The control policy, as one pure function so it can be tested and explained
 * on its own. The leader calls it every `controlMs`.
 *
 * Three rules, each with a lesson from the simulation baked in:
 *  1. A region gets a copy when *its own clients* send enough ops. Demand is
 *     credited to the request's origin region, not to the copy that happened
 *     to serve it, or remote regions never get copies.
 *  2. Inside a region, copies are added or removed by how busy they are.
 *  3. The leader moves toward the RTT-weighted centroid of *exclusive* ops
 *     only (exclusive calls and escrow borrows). Reads from a far region
 *     should spawn a copy there, not drag the leader away from its writers.
 */
import type { Config } from "./node.js";
import type { Latency, Region } from "./regions.js";

export interface PolicyInput {
  now: number;
  regions: Region[];
  /** Live copies: region and smoothed utilization (0..1). */
  copies: { name: string; region: Region; util: number }[];
  /** ops/s by origin region, all classes. */
  demand: Record<Region, number>;
  /** exclusive ops/s by origin region (exclusive calls + escrow borrows). */
  exclusiveDemand: Record<Region, number>;
  leaderRegion: Region;
  lastLeaderMoveAt: number;
  /** When each region's demand first dropped below the retire threshold. */
  lowSince: Record<Region, number>;
}

export interface Decision {
  spawn: Region[];
  retire: string[];
  moveLeaderTo?: Region;
}

export function decide(input: PolicyInput, cfg: Config, latency: Latency): Decision {
  const out: Decision = { spawn: [], retire: [] };

  for (const r of input.regions) {
    const here = input.copies.filter((c) => c.region === r);
    const demand = input.demand[r] ?? 0;

    if (here.length === 0) {
      if (demand >= cfg.spawnOpsPerSec) out.spawn.push(r);
      continue;
    }

    const lowFor = input.lowSince[r] === undefined ? 0 : input.now - input.lowSince[r]!;
    if (demand < cfg.spawnOpsPerSec / 2 && lowFor >= cfg.retireAfterMs) {
      out.retire.push(...here.map((c) => c.name)); // region went quiet
      continue;
    }

    const util = here.reduce((s, c) => s + c.util, 0) / here.length;
    if (util > cfg.scaleUpUtil && here.length < cfg.maxCopiesPerRegion) out.spawn.push(r);
    else if (util < cfg.scaleDownUtil && here.length > 1) out.retire.push(here[here.length - 1]!.name);
  }

  // Leader placement: minimise the exclusive-op-weighted RTT.
  const total = Object.values(input.exclusiveDemand).reduce((a, b) => a + b, 0);
  if (total >= cfg.leaderMinOpsPerSec && input.now - input.lastLeaderMoveAt >= cfg.leaderCooldownMs) {
    const cost = (c: Region) =>
      Object.entries(input.exclusiveDemand).reduce((s, [r, w]) => s + w * latency.rttMs(r, c), 0);
    const current = cost(input.leaderRegion);
    let best = input.leaderRegion;
    for (const r of input.regions) if (cost(r) < cost(best)) best = r;
    if (best !== input.leaderRegion && current - cost(best) >= cfg.leaderMoveGain * current) {
      out.moveLeaderTo = best;
    }
  }
  return out;
}
