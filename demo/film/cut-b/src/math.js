// Small deterministic helpers. Nothing here reads a clock or Math.random.
export const clamp = (x, a = 0, b = 1) => (x < a ? a : x > b ? b : x);
export const lerp = (a, b, k) => a + (b - a) * k;
export const mix3 = (a, b, k) => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
/** Smootherstep from t0 to t1. */
export const ss = (t0, t1, t) => { const k = clamp((t - t0) / (t1 - t0)); return k * k * k * (k * (k * 6 - 15) + 10); };
export const outCubic = (k) => 1 - (1 - clamp(k)) ** 3;
export const outExpo = (k) => (k >= 1 ? 1 : 1 - 2 ** (-10 * clamp(k)));
export const inOut = (k) => { k = clamp(k); return k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2; };
export const inCubic = (k) => clamp(k) ** 3;
export const outBack = (k, s = 1.6) => { k = clamp(k) - 1; return 1 + (s + 1) * k * k * k + s * k * k; };
/** 0 → 1 → 0 window with soft edges. */
export const win = (a, b, t, i = 0.6, o = 0.6) => ss(a, a + i, t) * (1 - ss(b - o, b, t));
export const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);

export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export const gauss = (r) => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(6.283185307 * r());

/** Monotone cubic (PCHIP) through [t, v] keys: smooth, and it never overshoots a key. */
export function curve(keys) {
  const n = keys.length, h = [], d = [], m = new Array(n).fill(0);
  for (let i = 0; i < n - 1; i++) { h[i] = keys[i + 1][0] - keys[i][0]; d[i] = (keys[i + 1][1] - keys[i][1]) / h[i]; }
  for (let i = 1; i < n - 1; i++) if (d[i - 1] * d[i] > 0) { const a = 2 * h[i] + h[i - 1], b = h[i] + 2 * h[i - 1]; m[i] = (a + b) / (a / d[i - 1] + b / d[i]); }
  return (t) => {
    if (t <= keys[0][0]) return keys[0][1];
    if (t >= keys[n - 1][0]) return keys[n - 1][1];
    let i = 0; while (t > keys[i + 1][0]) i++;
    const s = (t - keys[i][0]) / h[i], s2 = s * s, s3 = s2 * s;
    return (2 * s3 - 3 * s2 + 1) * keys[i][1] + (s3 - 2 * s2 + s) * h[i] * m[i] + (-2 * s3 + 3 * s2) * keys[i + 1][1] + (s3 - s2) * h[i] * m[i + 1];
  };
}

const D = Math.PI / 180;
/** Unit vector: lon 0 faces +z, east is +x, north is +y. */
export const ll = (lon, lat) => [Math.cos(lat * D) * Math.sin(lon * D), Math.sin(lat * D), Math.cos(lat * D) * Math.cos(lon * D)];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
export const add = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
export const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const ang = (a, b) => Math.acos(clamp(dot(a, b), -1, 1));
export function slerp(a, b, k) {
  const w = ang(a, b), s = Math.sin(w);
  if (s < 1e-4) return norm(mix3(a, b, k));
  const x = Math.sin((1 - k) * w) / s, y = Math.sin(k * w) / s;
  return [a[0] * x + b[0] * y, a[1] * x + b[1] * y, a[2] * x + b[2] * y];
}
/** Point on a great-circle arc that leaves altitude ha, lands at hb and swells in between. */
export function arc(a, b, k, ha = 0, hb = 0, lift = 0.32) {
  const w = ang(a, b), h = lerp(ha, hb, k) + lift * Math.min(1, w) * 4 * k * (1 - k) * (0.35 + 0.65 * Math.min(1, w));
  return mul(slerp(a, b, k), 1 + h);
}
export const tangents = (n) => { const e = norm(cross([0, 1, 0], n)); return [e, cross(n, e)]; };
