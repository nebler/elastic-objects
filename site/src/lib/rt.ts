/**
 * The bridge between the figures and the real runtime.
 *
 * `runtime/src/core` imports nothing of Cloudflare's or Node's, and its
 * deterministic simulator runs all nodes of an object in one process on a
 * virtual clock. So a page can host the real thing: real copies, gossip,
 * borrowing, journals and handoffs. Only the network, the disks and the clock
 * are simulated. The simulator needs one function that browsers lack.
 */
import { SimWorld, type SimOptions } from "../../../runtime/src/core/sim";
import { Copy } from "../../../runtime/src/core/copy";
import { Leader } from "../../../runtime/src/core/leader";
import type { ElasticDef } from "../../../runtime/src/core/define";
import { loop, reduced, type Loop } from "./viz";

if (typeof (globalThis as any).setImmediate !== "function") {
  const channel = new MessageChannel();
  const queue: (() => void)[] = [];
  channel.port1.onmessage = () => queue.shift()?.();
  (globalThis as any).setImmediate = (f: () => void) => {
    queue.push(f);
    channel.port2.postMessage(0);
  };
}

export { SimWorld, Copy, Leader };
export type Range = [number, number];
export const REGIONS = ["us-west", "us-east", "eu", "asia", "sa"];
/** Copies neither come nor go by themselves, and the leader stays. */
export const PINNED = { scaleDownUtil: -1, scaleUpUtil: 99, retireAfterMs: 1e12, spawnOpsPerSec: 1e9, leaderMinOpsPerSec: 1e9 };

/** Private fields of the nodes, which a figure may look at and never changes. */
type Peek<T> = Omit<T, never> & Record<string, any>;

export const leaderOf = (w: SimWorld): Peek<Leader> | undefined =>
  [...w.nodes.values()].find((n: any) => n instanceof Leader && n.active && !n.movedTo && !n.retired) as any;
export const copiesOf = (w: SimWorld): Peek<Copy>[] => [...w.nodes.values()].filter((n: any) => n instanceof Copy && n.ready && !n.drained) as any;
export const copyIn = (w: SimWorld, region: string) => copiesOf(w).find((c) => c.region === region);

/** Units a copy can sell now, as serial ranges. */
export const shareOf = (c: Peek<Copy> | undefined, pool: string): Range[] => c?.desks.get(pool)?.share.ranges ?? [];
export const poolOf = (l: Peek<Leader> | undefined, pool: string): Range[] => l?.pool(pool)?.ranges ?? [];
export const count = (rs: Range[]) => rs.reduce((n, [a, b]) => n + b - a, 0);

/** A world with an object in it, and a copy in each of `regions`. */
export async function start(def: ElasticDef, params: unknown, regions: string[] = [], opts: SimOptions = {}): Promise<SimWorld> {
  const w = new SimWorld(def, { ...opts, config: { ...(regions.length ? PINNED : {}), ...opts.config } });
  await w.run(async () => {
    await w.client.create(params);
    for (const r of regions) await leaderOf(w)!.spawnCopy(r);
    await w.client.topology(true);
  });
  return w;
}

/**
 * Advance a world while `el` is on screen. `speed` is virtual time per real
 * time. `step` runs before each slice, to send load; `draw` after it.
 */
export function pump(el: Element, world: () => SimWorld | null, o: { speed?: () => number; step?: (ms: number) => void; draw: () => void; auto?: boolean }): Loop {
  let busy = false;
  return loop(
    el,
    (dt) => {
      const w = world();
      if (busy || !w || dt <= 0) return;
      busy = true;
      const ms = dt * 1000 * (o.speed?.() ?? 1);
      o.step?.(ms);
      void w.advance(ms).then(() => {
        busy = false;
        o.draw();
      });
    },
    { auto: o.auto },
  );
}

/** Run a world for a while in one go: what a figure shows before it plays, and all it shows under reduced motion. */
export async function skip(w: SimWorld, ms: number, step?: (ms: number) => void, slice = 50) {
  for (let t = 0; t < ms; t += slice) {
    step?.(slice);
    await w.advance(slice);
  }
}

/** A play/pause button bound to a loop. */
export function playButton(root: HTMLElement, l: Loop) {
  const b = root.querySelector<HTMLButtonElement>("[data-play]")!;
  const show = () => {
    b.textContent = l.running ? "Pause" : "Play";
    b.setAttribute("aria-pressed", String(l.running));
  };
  b.addEventListener("click", () => {
    if (l.running) l.stop();
    else l.start();
    show();
  });
  show();
  return show;
}

/** Turns a rate per second into calls per slice, without randomness. */
export function pacer() {
  const owed: Record<string, number> = {};
  return (key: string, perSec: number, ms: number, f: () => void) => {
    owed[key] = (owed[key] ?? 0) + (perSec * ms) / 1000;
    while (owed[key]! >= 1) {
      owed[key]!--;
      f();
    }
  };
}

export const short = (name: string) => {
  const p = name.split("/");
  return p[1] === "dir" ? "directory" : p[2] === "leader" ? `leader ${p[3]}` : `${p[3]}`;
};
export { reduced };
