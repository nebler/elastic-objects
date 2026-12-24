/**
 * Small client-side helpers shared by every visualization. No dependencies.
 *
 * - `mount(sel, init)`: run `init` once for every element matching `sel`.
 * - `loop(el, frame)`: a requestAnimationFrame loop that only runs while `el`
 *   is on screen and the tab is visible. `frame(dt, t)` gets seconds.
 * - `reduced()`: true when the reader asked for less motion. Every
 *   visualization then draws a static frame and only moves on explicit input.
 */

export const NS = "http://www.w3.org/2000/svg";

export const C = {
  bg: "#0f1420",
  bg2: "#131a28",
  bg3: "#1a2233",
  line: "#273145",
  line2: "#34405a",
  text: "#dfe3ea",
  text2: "#b4bccb",
  dim: "#8891a5",
  muted: "#5f6880",
  blue: "#58c4dd",
  blue2: "#3a9ab3",
  blueDk: "#1c758a",
  brown: "#a0785a",
  tan: "#c69c6d",
  yellow: "#e8c468",
  green: "#83c167",
  red: "#fc6255",
  purple: "#a48fd1",
};

export const REGION_COLORS: Record<string, string> = {
  "us-east": C.blue,
  "us-west": C.purple,
  eu: C.tan,
  asia: C.green,
  sa: C.yellow,
};

export function reduced(): boolean {
  return typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function mount(sel: string, init: (el: HTMLElement) => void): void {
  const run = () =>
    document.querySelectorAll<HTMLElement>(sel).forEach((el) => {
      if (el.dataset.mounted) return;
      el.dataset.mounted = "1";
      try {
        init(el);
      } catch (e) {
        console.error(`viz ${sel} failed`, e);
      }
    });
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", run);
  else run();
}

export function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number> = {},
  parent?: Element,
): SVGElementTagNameMap[K] {
  const e = document.createElementNS(NS, tag);
  for (const k in attrs) e.setAttribute(k, String(attrs[k]));
  if (parent) parent.appendChild(e);
  return e;
}

export function setAttrs(e: Element, attrs: Record<string, string | number>): void {
  for (const k in attrs) e.setAttribute(k, String(attrs[k]));
}

export interface Loop {
  start(): void;
  stop(): void;
  readonly running: boolean;
}

/** rAF loop gated on visibility. Under reduced motion it never auto-starts. */
export function loop(el: Element, frame: (dt: number, t: number) => void, opts: { auto?: boolean } = {}): Loop {
  let raf = 0;
  let last = 0;
  let t = 0;
  let wanted = opts.auto ?? !reduced();
  let visible = false;
  const tick = (now: number) => {
    const dt = last ? Math.min(0.05, (now - last) / 1000) : 0;
    last = now;
    t += dt;
    frame(dt, t);
    raf = requestAnimationFrame(tick);
  };
  const sync = () => {
    const should = wanted && visible && document.visibilityState === "visible";
    if (should && !raf) {
      last = 0;
      raf = requestAnimationFrame(tick);
    } else if (!should && raf) {
      cancelAnimationFrame(raf);
      raf = 0;
    }
  };
  new IntersectionObserver((es) => {
    visible = es.some((e) => e.isIntersecting);
    sync();
  }, { rootMargin: "80px" }).observe(el);
  document.addEventListener("visibilitychange", sync);
  return {
    start() {
      wanted = true;
      sync();
    },
    stop() {
      wanted = false;
      sync();
    },
    get running() {
      return wanted;
    },
  };
}

export const ease = {
  inOut: (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
  out: (t: number) => 1 - Math.pow(1 - t, 3),
  smooth: (t: number) => t * t * (3 - 2 * t),
};

export const clamp = (x: number, a: number, b: number) => Math.max(a, Math.min(b, x));
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** Seeded PRNG (mulberry32), so every replay of a visualization is the same. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Exponential inter-arrival time for a Poisson process of `rate` per second. */
export function expo(r: () => number, rate: number): number {
  return -Math.log(1 - r()) / rate;
}

export function fmt(n: number, digits = 0): string {
  return n.toLocaleString("en-US", { maximumFractionDigits: digits, minimumFractionDigits: digits });
}

/** Run `cb` once when `el` first scrolls into view (or at once under reduced motion). */
export function onceVisible(el: Element, cb: () => void, threshold = 0.25): void {
  const io = new IntersectionObserver((es) => {
    if (es.some((e) => e.isIntersecting)) {
      io.disconnect();
      cb();
    }
  }, { threshold });
  io.observe(el);
}

/** A tiny tween on rAF. Resolves at once under reduced motion. */
export function tween(ms: number, f: (t: number) => void, e: (t: number) => number = ease.inOut): Promise<void> {
  if (reduced() || ms <= 0) {
    f(1);
    return Promise.resolve();
  }
  return new Promise((res) => {
    const t0 = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - t0) / ms);
      f(e(t));
      if (t < 1) requestAnimationFrame(step);
      else res();
    };
    requestAnimationFrame(step);
  });
}
