// SVG world map for one pane: region dots, copies as rings, a gliding leader
// marker, escrow share bars, borrow arcs, and crowd halos.

import { H, W, graticulePath, landDotsPath, project } from "./world";

export const REGIONS = ["us-west", "us-east", "sa", "eu", "asia"] as const;
export type Region = (typeof REGIONS)[number];

export const REGION_POS: Record<Region, [number, number]> = {
  "us-east": project([-77, 39]),
  "us-west": project([-122, 37.5]),
  eu: project([8.5, 50]),
  asia: project([139.7, 35.7]),
  sa: project([-46.6, -23.5]),
};
export const REGION_LABEL: Record<Region, string> = {
  "us-east": "us-east",
  "us-west": "us-west",
  eu: "eu",
  asia: "asia",
  sa: "sa",
};
// label offsets so text doesn't sit on the rings
const LABEL_OFF: Record<Region, [number, number, "start" | "end" | "middle"]> = {
  "us-east": [16, 30, "start"],
  "us-west": [0, 30, "middle"],
  eu: [0, -34, "middle"],
  asia: [-12, 34, "end"],
  sa: [16, 30, "start"],
};

const NS = "http://www.w3.org/2000/svg";
const el = <K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}, parent?: Element) => {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  parent?.appendChild(e);
  return e;
};

let landCache: string | null = null;

export class WorldMap {
  svg: SVGSVGElement;
  private rings = new Map<Region, SVGGElement>();
  private ringCount = new Map<Region, number>();
  private shareFill = new Map<Region, SVGRectElement>();
  private shareText = new Map<Region, SVGTextElement>();
  private halo = new Map<Region, SVGCircleElement>();
  private dot = new Map<Region, SVGCircleElement>();
  private arcs: SVGGElement;
  private leader: SVGGElement;
  private leaderAt: Region | null = null;
  private strain: SVGCircleElement;
  private leaderLabel!: SVGTextElement;
  private liveArcs = 0;

  constructor(host: HTMLElement, private elastic: boolean) {
    this.svg = el("svg", { viewBox: `0 0 ${W} ${H}`, class: "map", role: "img", "aria-label": "World map of regions" });
    host.appendChild(this.svg);
    const defs = el("defs", {}, this.svg);
    const rg = el("radialGradient", { id: "crowd" }, defs);
    el("stop", { offset: "0%", "stop-color": "#58c4dd", "stop-opacity": 0.28 }, rg);
    el("stop", { offset: "100%", "stop-color": "#58c4dd", "stop-opacity": 0 }, rg);

    el("path", { d: graticulePath(), class: "graticule" }, this.svg);
    landCache ??= landDotsPath();
    el("path", { d: landCache, class: "land" }, this.svg);

    const haloLayer = el("g", {}, this.svg);
    this.arcs = el("g", { class: "arcs" }, this.svg);
    const regionLayer = el("g", {}, this.svg);

    for (const r of REGIONS) {
      const [x, y] = REGION_POS[r];
      this.halo.set(r, el("circle", { cx: x, cy: y, r: 0, fill: "url(#crowd)", class: "halo" }, haloLayer));
      const g = el("g", { transform: `translate(${x},${y})`, class: "region" }, regionLayer);
      this.rings.set(r, el("g", { class: "rings" }, g));
      this.ringCount.set(r, 0);
      this.dot.set(r, el("circle", { r: 4.5, class: "dot" }, g));
      const [lx, ly, anchor] = LABEL_OFF[r];
      el("text", { x: lx, y: ly, "text-anchor": anchor, class: "rlabel" }, g).textContent = REGION_LABEL[r];
      if (elastic) {
        // vertical escrow bar to the right of the dot
        const bx = 14, bh = 34;
        el("rect", { x: bx, y: -bh / 2, width: 5, height: bh, rx: 1.5, class: "share-bg" }, g);
        const f = el("rect", { x: bx, y: bh / 2, width: 5, height: 0, rx: 1.5, class: "share-fill" }, g);
        f.dataset.bh = String(bh);
        this.shareFill.set(r, f);
        this.shareText.set(r, el("text", { x: bx + 9, y: -bh / 2 + 7, class: "share-text" }, g));
      }
    }
    const [hx, hy] = REGION_POS["us-east"];
    this.strain = el("circle", { cx: hx, cy: hy, r: 26, class: "strain" }, regionLayer);

    this.leader = el("g", { class: "leader" }, this.svg);
    el("circle", { r: 15, class: "leader-halo" }, this.leader);
    el("path", { d: "M0,-7 L7,0 L0,7 L-7,0 Z", class: "leader-mark" }, this.leader);
    this.leaderLabel = el("text", { y: -20, "text-anchor": "middle", class: "leader-label" }, this.leader);
    this.leaderLabel.textContent = elastic ? "leader" : "home";
    this.setLeader("us-east", true);
  }

  setLeader(r: Region, instant = false) {
    if (r === this.leaderAt) return;
    const [x, y] = REGION_POS[r];
    if (this.leaderAt && !instant) this.trail(this.leaderAt, r);
    this.leader.style.transition = instant ? "none" : "";
    this.leader.style.transform = `translate(${x}px, ${y}px)`;
    this.leaderAt = r;
  }

  /** Unallocated stock held at the leader, if the backend reports it. */
  setPool(n: number | null) {
    if (!this.elastic) return;
    this.leaderLabel.textContent = n === null ? "leader" : `leader · pool ${n >= 1000 ? `${(n / 1000).toFixed(1)}k` : n}`;
  }

  setCopies(copies: Partial<Record<Region, number>>) {
    for (const r of REGIONS) {
      const want = Math.min(copies[r] ?? 0, 10);
      const g = this.rings.get(r)!;
      let have = this.ringCount.get(r)!;
      while (have < want) {
        const c = el("circle", { r: 9 + have * 4.2, class: "ring" }, g);
        c.dataset.i = String(have);
        have++;
      }
      while (have > want) {
        have--;
        const c = g.querySelector(`circle.ring[data-i="${have}"]:not(.out)`);
        if (c) {
          c.classList.add("out");
          setTimeout(() => c.remove(), 700);
        }
      }
      this.ringCount.set(r, want);
      this.dot.get(r)!.classList.toggle("active", want > 0);
    }
  }

  setShares(shares: Partial<Record<Region, number>>) {
    if (!this.elastic) return;
    // relative scale: bars compare regions with each other
    const max = Math.max(50, ...REGIONS.map((r) => shares[r] ?? 0));
    for (const r of REGIONS) {
      const v = shares[r] ?? 0;
      const f = this.shareFill.get(r)!;
      const bh = Number(f.dataset.bh);
      const hgt = Math.max(0, Math.min(1, v / max)) * bh;
      f.setAttribute("height", hgt.toFixed(1));
      f.setAttribute("y", (bh / 2 - hgt).toFixed(1));
      this.shareText.get(r)!.textContent = v >= 1000 ? `${(v / 1000).toFixed(1)}k` : String(v);
    }
  }

  setCrowd(weights: Partial<Record<Region, number>> | null, intensity: number) {
    for (const r of REGIONS) {
      const w = weights?.[r] ?? 0;
      this.halo.get(r)!.setAttribute("r", (w * 150 * intensity).toFixed(1));
    }
  }

  setStrain(level: number) {
    // 0..1, plain mode only: the single home object glowing under overload
    this.strain.style.opacity = String(Math.min(1, level));
    this.strain.classList.toggle("on", level > 0.05);
  }

  private arcPath(a: Region, b: Region) {
    const [x1, y1] = REGION_POS[a];
    const [x2, y2] = REGION_POS[b];
    const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
    const d = Math.hypot(x2 - x1, y2 - y1);
    const cy = Math.max(14, my - Math.min(d * 0.32, 110));
    return `M${x1},${y1} Q${mx},${cy} ${x2},${y2}`;
  }

  borrow(from: Region, to: Region, label: string) {
    if (this.liveArcs > 8) return;
    this.liveArcs++;
    const g = el("g", { class: "arc" }, this.arcs);
    const d = this.arcPath(from, to);
    el("path", { d, class: "arc-path", pathLength: 1 }, g);
    const dot = el("circle", { r: 3, class: "arc-dot" }, g);
    const motion = el("animateMotion", { dur: "0.9s", fill: "freeze", path: d }, dot);
    (motion as SVGAnimationElement).beginElement?.();
    const [x1, y1] = REGION_POS[from];
    const [x2, y2] = REGION_POS[to];
    const my = (y1 + y2) / 2;
    const cy = Math.max(14, my - Math.min(Math.hypot(x2 - x1, y2 - y1) * 0.32, 110));
    const t = el("text", { x: (x1 + x2) / 2, y: (my + cy) / 2 - 6, "text-anchor": "middle", class: "arc-label" }, g);
    t.textContent = label;
    setTimeout(() => g.classList.add("fade"), 1300);
    setTimeout(() => {
      g.remove();
      this.liveArcs--;
    }, 2200);
  }

  private trail(from: Region, to: Region) {
    const g = el("g", { class: "trail" }, this.arcs);
    el("path", { d: this.arcPath(from, to), class: "trail-path", pathLength: 1 }, g);
    setTimeout(() => g.classList.add("fade"), 1800);
    setTimeout(() => g.remove(), 3000);
  }

  pulse(r: Region, kind: "spawn" | "retire") {
    const [x, y] = REGION_POS[r];
    const c = el("circle", { cx: x, cy: y, r: 8, class: `pulse ${kind}` }, this.arcs);
    setTimeout(() => c.remove(), 1000);
  }
}
