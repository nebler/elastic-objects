// The film. draw(t) is a pure function of t: every list below is built once from fixed seeds.
import { clamp, lerp, mix3, ss, outCubic, outExpo, inOut, inCubic, outBack, win, hex, rng, gauss, curve, ll, dot, cross, norm, add, mul, sub, ang, slerp, arc, tangents } from "./math.js";
import { R, RID, RLL, RP, PEOPLE, person } from "./geo.js";
import { S, W, H } from "./gfx.js";
import { makeSale } from "./sale.js";

export const DURATION = 89;
export const FPS = 60;

export const C = { blue: hex("#58c4dd"), pale: hex("#bfeefb"), amber: hex("#e0a266"), brown: hex("#a0785a"), coral: [1, 0.31, 0.23], gold: hex("#f3cc83"), white: [1, 0.97, 0.9] };
const HUE = ["#e8c468", "#58c4dd", "#83c167", "#a48fd1", "#f08f6b"].map(hex);
const TAU = Math.PI * 2;
const ALT = 0.1, ORB = 0.085; // orb height above ground, sprite radius (the body is half of it)
const use = 1, usw = 0, eu = 2, asia = 3, sa = 4;

/* ---------------------------------------------------------------- camera */
// t, lon, lat, range from the target, tilt (0 = straight down), heading, target altitude, aperture
const CAM = [
  [0, -80, 41, 0.80, 66, -58, 0.10, 0.010],
  [4.2, -79, 40.5, 0.98, 60, -50, 0.10, 0.009],
  [7.8, -78, 40, 1.35, 48, -34, 0.09, 0.006],
  [11.4, -62, 33, 2.75, 10, -6, 0.0, 0.001],
  [14.2, -72, 36, 1.75, 34, 14, 0.06, 0.004],
  [17.6, -78, 39, 0.98, 52, 34, 0.09, 0.008],
  [20.8, -78, 39.5, 0.86, 54, 44, 0.10, 0.009],
  [24.6, -52, 50, 2.75, 6, 6, 0.0, 0.001],
  [28.2, -30, 48, 2.6, 6, 0, 0.0, 0.001],
  [31.2, 7, 48, 0.92, 52, -24, 0.06, 0.008],
  [33.8, 12, 48.5, 0.88, 54, -38, 0.06, 0.008],
  [37.0, -58, 41, 2.0, 1, -4, 0.0, 0.001],
  [43.9, -64, 43, 1.9, 1, 3, 0.0, 0.001],
  [46.4, -79, 40, 1.02, 58, 28, 0.20, 0.007],
  [49.6, -84, 41, 1.10, 56, 44, 0.20, 0.006],
  [51.5, -165, 50, 1.9, 26, 20, 0.05, 0.003],
  [53.3, -229, 37, 1.15, 52, 10, 0.18, 0.006],
  [54.6, -285, 48, 1.8, 28, 14, 0.06, 0.003],
  [56.3, -350, 48, 1.2, 48, 24, 0.18, 0.005],
  [57.5, -360, 40, 1.6, 42, 12, 0.24, 0.002],
  [58.7, -378, 24, 1.95, 22, 4, 0.05, 0.001],
  [60.9, -408, -11, 1.12, 54, 20, 0.12, 0.004],
  [62.5, -385, 19, 3.1, 0, 2, 0.0, 0.0],
  [63.6, -386, 21, 2.95, 1, 4, 0.0, 0.0],
  [65.1, -409, -11, 1.1, 54, 16, 0.12, 0.004],
  [66.2, -414, -10, 1.3, 44, 10, 0.08, 0.003],
  [69.2, -440, 16, 6.7, 0, 0, 0.0, 0],
  [89, -440, 16, 6.7, 0, 0, 0.0, 0],
];
const cam = [1, 2, 3, 4, 5, 6, 7].map((i) => curve(CAM.map((k) => [k[0], i === 3 ? Math.log(k[i]) : k[i]])));
// In the sale the globes turn under a fixed camera, following the crowd.
const spinSale = curve([[69.2, -440], [71, -452], [73.4, -580], [75.5, -704], [77, -768], [79.5, -800], [89, -830]]);
// Longitude of noon. It only ever moves west.
const noon = curve([[0, -196], [9, -205], [18, -232], [29, -262], [35, -285], [44, -400], [49, -440], [52.6, -560], [55.6, -700], [60, -790], [68, -860], [89, -1330]]);

/* ---------------------------------------------------------------- crowds */
const act = [
  curve([[0, 0.12], [8, 0.16], [11.5, 0.9], [17.5, 1], [20, 0.45], [23.5, 0.95], [29, 0.8], [36, 0.6], [46, 0.8], [51, 0.3], [57, 0.15], [68, 0.4]]),
  curve([[0, 0.2], [8, 0.3], [11.5, 1], [17.5, 1], [20, 0.5], [23.5, 1], [29, 0.8], [36, 0.7], [46, 1], [51, 0.3], [57, 0.25], [68, 0.4]]),
  curve([[0, 0.12], [8, 0.16], [11.5, 0.9], [17.5, 1], [20, 0.45], [23.5, 0.95], [31, 0.7], [36, 0.7], [46, 0.4], [53, 0.4], [55.5, 1.1], [60, 0.6], [68, 0.4]]),
  curve([[0, 0.12], [8, 0.16], [11.5, 0.9], [17.5, 1], [20, 0.45], [23.5, 0.95], [36, 0.5], [46, 0.35], [49.5, 0.5], [52, 1.2], [55.5, 0.4], [68, 0.4]]),
  curve([[0, 0.12], [8, 0.16], [11.5, 0.9], [17.5, 1], [20, 0.45], [23.5, 0.95], [36, 0.7], [46, 0.35], [58.5, 0.35], [60.5, 1.25], [66, 1], [68, 0.4]]),
];

/* ---------------------------------------------------------------- requests */
const reqs = [];
const travel = (a, b) => 0.62 + 0.62 * ang(a, b);
const q = rng(4242);
const push = (o) => reqs.push({ s: q(), lift: 0.24 + 0.2 * q(), ...o });

// 1. A few people, one object.
for (const [t0, lon, lat] of [[0.05, -95, 45], [2.7, -88, 33], [4.0, -104, 40], [4.35, -84, 30], [5.4, -74, 45], [5.7, -98, 36], [5.95, -90, 42], [6.7, -110, 45], [6.95, -81, 27], [7.15, -95, 30], [7.35, -71, 43], [7.7, -100, 41], [7.9, -86, 38]])
  push({ t0, a: ll(lon, lat), r: use, to: use, ok: true, big: 1.35 });
// 2. The crowd. The same list plays twice: at one object, then at the elastic one.
const crowd = [];
{ let t = 8.2; while (t < 18.2) { const rate = 4 + 116 * ss(8, 12.2, t); t += -Math.log(1 - q()) / rate; const x = q(); const r = x < 0.3 ? use : x < 0.47 ? usw : x < 0.7 ? eu : x < 0.83 ? asia : sa; crowd.push({ t0: t, a: person(r, q), r }); } }
{ let free = 0;
  const arr = crowd.map((c) => ({ ...c, d: travel(c.a, RP[use]) })).sort((x, y) => x.t0 + x.d - y.t0 - y.d);
  for (const c of arr) { const ta = c.t0 + c.d, ok = ta >= free; if (ok) free = ta + 0.15; if (ta < 19.6) push({ t0: c.t0, a: c.a, r: c.r, to: use, ok, d1: c.d }); } }
// 3. Same crowd, elastic.
const BUD = [[usw, 20.75], [eu, 21.05], [sa, 21.35], [asia, 21.65]].map(([r, t0]) => ({ r, t0, t1: t0 + 1.0 + 1.1 * Math.min(1.6, ang(RP[use], RP[r])) }));
const bornAt = [0, 1, 2, 3, 4].map((r) => (r === use ? -9 : BUD.find((b) => b.r === r).t1));
crowd.forEach((c, i) => {
  const t0 = c.t0 + 13.6; if (t0 > 32) return;
  const local = t0 + 0.7 > bornAt[c.r]; const to = local ? c.r : use;
  push({ t0, a: c.a, r: c.r, to, ok: local || i % 3 === 0 });
});
// 4. Reads: hollow, quick, answered right here.
{ let t = 29.6; while (t < 34.6) { t += -Math.log(1 - q()) / 36; push({ t0: t, a: person(eu, q, 2), r: eu, to: eu, ok: true, read: true, d1: 0.5, d2: 0.46 }); } }
// 5. Merges: each region writes in its own colour and nobody waits.
{ let t = 35.4; while (t < 40.2) { t += -Math.log(1 - q()) / 70; const r = Math.floor(q() * 5); push({ t0: t, a: person(r, q), r, to: r, ok: true, col: HUE[r], merge: true }); } }
// Quiet traffic under the later scenes, always to the nearest copy.
{ let t = 44; while (t < 67) { t += -Math.log(1 - q()) / 52; const x = q() * act.reduce((s, f) => s + f(t), 0); let r = 0, s = 0; for (; r < 4; r++) { s += act[r](t); if (x < s) break; } push({ t0: t, a: person(r, q), r, to: r, ok: true, dim: 0.62 }); } }
for (const r of reqs) { r.d1 ??= travel(r.a, RP[r.to]); r.d2 ??= 0.45 + 0.4 * ang(r.a, RP[r.to]); r.ta = r.t0 + r.d1; r.end = r.ta + (r.ok ? r.d2 + 0.7 : 1.5); }
reqs.sort((a, b) => a.t0 - b.t0);

/* ---------------------------------------------------------------- merge rings */
const M0 = 36.2, SYNC = 39.6, SAME = 42.55;
const heard = [0, 1, 2, 3, 4].map((to) => [0, 1, 2, 3, 4].map((from) => { if (to === from) return M0; const send = SYNC + from * 0.16; return { send, at: send + 0.7 + 0.85 * ang(RP[from], RP[to]) }; }));

/* ---------------------------------------------------------------- the leader */
const MOVES = [{ from: use, to: asia, t0: 50.0, t1: 52.3 }, { from: asia, to: eu, t0: 53.9, t1: 55.8 }];
export function leaderAt(t) {
  let r = use, stand = outBack(ss(44.6, 45.6, t), 1.2), u = RP[use], fly = 0;
  for (const m of MOVES) {
    if (t < m.t0 - 0.45) break;
    if (t < m.t1) { const k = inOut((t - m.t0) / (m.t1 - m.t0)); u = slerp(RP[m.from], RP[m.to], k); r = -1; fly = Math.sin(Math.PI * k) * 0.16; stand = 1 - ss(m.t0 - 0.45, m.t0 + 0.05, t); if (t < m.t0) r = m.from; } else { r = m.to; u = RP[m.to]; stand = outBack((t - m.t1) / 0.75, 1.9); fly = 0; }
  }
  return { r, u, stand, fly, on: ss(44.4, 45.2, t) };
}
const exact = [];
{ const inMove = (t) => MOVES.some((m) => t > m.t0 - 0.6 && t < m.t1 + 0.25);
  const lr = (t) => (t < 51 ? use : t < 55 ? asia : eu); let k = 0;
  for (let ta = 45.9; ta < 57.1; ta += 0.27) { if (inMove(ta)) continue; const L = lr(ta); let r = [eu, sa, usw, asia, use][k++ % 5]; if (r === L) r = [eu, sa, usw, asia, use][k++ % 5]; exact.push({ ta, L, r, a: k % 2 ? person(L, q) : RP[r], far: !(k % 2) }); } }

/* ---------------------------------------------------------------- ticket shares */
// Every ticket is one record: poured at the leader, dealt to one region, maybe lent once, sold to one person.
const SHARE = [15, 21, 27, 15, 12];
const tickets = [];
const stackPos = (r, k) => { return { h: 0.086 + 0.0262 * Math.floor(k / 3), x: ((k % 3) - 1) * 0.0275 }; };
{ let n = 0;
  const order = [];
  for (const r of [eu, usw, asia, use, sa]) for (let k = 0; k < SHARE[r]; k++) order.push([r, k]);
  for (const [r, k] of order) { const pk = n++; tickets.push({ r, pour: 56.5 + pk * 0.011, pool: pk, k, deal: r === eu ? null : 58.0 + [0.5, 0.25, 0, 0.75, 0][r] + (SHARE[r] - k) * 0 + k * 0.035, out: null, buyer: null, lent: null }); }
  const at = (r) => tickets.filter((x) => x.r === r).sort((a, b) => b.k - a.k);
  at(sa).forEach((x, i) => { x.out = 60.1 + i * 0.125; x.buyer = person(sa, q, 1.1); });
  at(use).slice(0, 5).forEach((x, i) => { x.out = 60.4 + i * 0.7; x.buyer = person(use, q); });
  at(asia).slice(0, 4).forEach((x, i) => { x.out = 60.6 + i * 0.8; x.buyer = person(asia, q); });
  // The leader's own column lends what South America lacks: first one ticket, then a string of them.
  at(eu).slice(0, 16).forEach((x, i) => { x.lent = i === 0 ? 62.75 : 63.35 + i * 0.085; x.hero = i === 0; x.dur = i === 0 ? 2.15 : 1.5; x.out = x.lent + x.dur + (i === 0 ? 0.28 : 0.2); x.buyer = i === 0 ? ll(-43.9, -19.9) : person(sa, q, 1.1); });
}
const EMPTY = 60.1 + 0.125 * 12;

/* ---------------------------------------------------------------- words */
// [text, in, out, x, y, size]
export const WORDS = [
  ["one object", 2.3, 5.9, 0.5, 0.86, 64],
  ["turned away", 12.8, 16.6, 0.5, 0.86, 64],
  ["elastic object", 23.0, 27.0, 0.5, 0.88, 64],
  ["read nearby", 30.4, 33.6, 0.5, 0.86, 64],
  ["write anywhere", 36.2, 40.6, 0.56, 0.70, 64],
  ["one leader", 45.9, 49.3, 0.5, 0.88, 64],
  ["borrow", 61.9, 65.0, 0.63, 0.80, 64],
  ["each sold once", 81.2, 84.3, 0.5, 0.925, 50],
  ["Elastic Objects", 85.9, 99, 0.5, 0.70, 92],
];
export const CARD = ["Sale replayed from one local run. Planet illustrated; CPU and distance modelled.", 86.7, 99, 0.5, 0.80, 30];

/* ================================================================ drawing */
export function createFilm(stage, trace) {
  const { sprites, lines, camera, globes, bloom, fin, U } = stage;
  const sale = makeSale(trace);
  let yaw = 0, cy = 1, sy = 0; const centers = [[0, 0, 0], [0, 0, 0]];
  const trim = [0, 0]; let CY = [1, 1], SY = [0, 0];
  const setYaw = (a) => { yaw = a; cy = Math.cos(a); sy = Math.sin(a); CY = trim.map((x) => Math.cos(a + x)); SY = trim.map((x) => Math.sin(a + x)); };
  /** Earth frame → world, on globe g. */
  const P = (v, g = 0) => { const c = centers[g], a = CY[g], b = SY[g]; return [a * v[0] + b * v[2] + c[0], v[1] + c[1], -b * v[0] + a * v[2] + c[2]]; };
  const D = (p, s, c, a, k, x, rot, bias) => sprites.put(p, s, c, a, k, x, rot, bias);

  function orb(g, u, o = {}) {
    const { s = 1, col = C.blue, a = 1, core = 1, alt = ALT } = o; const p = P(mul(u, 1 + alt), g);
    D(p, ORB * 2.6 * s, col, 0.09 * a, S.glow, 0, 0, 0.3); D(p, ORB * s, col, a, S.orb, core);
    // light thrown on the ground below
    D(P(mul(u, 1.004), g), 0.085 * s, col, 0.1 * a, S.glow, 0, 0, 0.4);
  }
  function trail(g, f, k0, k1, n, w, c, a) {
    let pa = null; for (let i = 0; i <= n; i++) { const z = i / n, p = P(f(lerp(k0, k1, z)), g); if (pa) lines.seg(pa, p, w * ((i - 1) / n), w * z, c, a * ((i - 1) / n) ** 1.6, a * z ** 1.6); pa = p; }
  }
  function thread(g, a, b, k0, k1, c, al, w = 0.0022, h = ALT, lift = 0.2, n = 40) {
    let pa = null, aa = 0; for (let i = 0; i <= n; i++) { const z = lerp(k0, k1, i / n), p = P(arc(a, b, z, h, h, lift), g); if (pa) lines.seg(pa, p, w, w, c, al, al); pa = p; }
  }
  function ripple(g, u, k, c, a, size = 0.09, alt = 0.006) { // flat ring on the ground
    if (k <= 0 || k >= 1) return; const r = size * outCubic(k), al = a * (1 - k) ** 1.5; const [e, n] = tangents(u); const N = 28; let pa = null;
    for (let i = 0; i <= N; i++) { const th = (i / N) * TAU, p = P(mul(norm(add(add(u, e, Math.cos(th) * r), n, Math.sin(th) * r)), 1 + alt), g); if (pa) lines.seg(pa, p, 0.0028, 0.0028, c, al, al); pa = p; }
  }
  function people(g, t, level, fade = 1) {
    for (const p of PEOPLE) {
      const A = level(p.r); const on = clamp((A - p.f * 0.75) * 3 + 0.12); const bob = Math.sin(t * (0.7 + p.g) + p.f * 40) * 0.5 + 0.5;
      const alt = 0.004 + on * (0.006 + 0.022 * p.g * bob); const br = (0.13 + on * (0.26 + 0.2 * bob)) * fade;
      D(P(mul(p.p, 1 + alt), g), p.z * (0.8 + 0.55 * on), C.amber, br, S.dot, 0, 0, 1);
    }
  }
  function column(g, u, h, on, t, w = 0.014) { // the leader's beam
    const b0 = ALT + 0.04, b = P(mul(u, 1 + b0), g); const N = 14; let pa = b;
    for (let i = 1; i <= N; i++) { const z = i / N, p = P(mul(u, 1 + b0 + h * z), g), z0 = (i - 1) / N; const f = (x) => on * (1 - x) ** 1.3; lines.seg(pa, p, w * 2.4, w * 2.4, C.gold, 0.1 * f(z0), 0.1 * f(z)); lines.seg(pa, p, w * 0.5, w * 0.5, C.white, 0.34 * f(z0), 0.34 * f(z)); pa = p; }
  }
  function crown(g, u, alt, t, on, s = 1) { // the leader's mark
    const p = P(mul(u, 1 + alt), g); D(p, 0.21 * s, C.gold, 0.09 * on, S.glow, 0, 0, 0.4); D(p, 0.05 * s, C.gold, on, S.diamond, 0, 0, 4); D(p, 0.024 * s, C.white, on, S.diamond, 0, 0, 9);
  }
  const ticket = (p, s, a, rot, c = C.gold) => { D(p, s, c, a, S.ticket, 0, rot, 2); };

  /* ---- one request */
  function request(g, r, t, at, vis = 1) {
    const T = t - r.t0; if (T < 0 || t > r.end) return; const o = at(r.to, r.ta), dim = (r.dim ?? 1) * vis, col = r.col ?? C.amber, z = (r.big ?? 1) * 0.0105;
    const f = (k) => arc(r.a, o, k, 0.006, ALT, r.lift);
    if (t < r.ta) {
      const k = inOut(T / r.d1) * 0.55 + (T / r.d1) * 0.45; const a = dim * clamp(T * 5) * (1 - 0.8 * ss(0.86, 1, k));
      trail(g, f, Math.max(0, k - 0.2), k, 7, z * 0.42, col, 0.55 * a);
      D(P(f(k), g), z, col, a, r.read ? S.ring : S.dot, 0.14); if (!r.read) D(P(f(k), g), z * 2.4, col, 0.22 * a, S.glow);
    } else if (r.ok) {
      if (r.merge) return;
      const k = (t - r.ta) / r.d2; if (k < 1) { const e = 1 - outCubic(k) * 0.6 - k * 0.4; const h = (x) => f(Math.max(0, x)); const go = dim * ss(0, 0.3, k); trail(g, h, Math.min(1, e + 0.22), e, 7, z * 0.5, C.blue, 0.7 * go); D(P(h(e), g), z * 1.05, C.blue, go, S.dot); D(P(h(e), g), z * 2.6, C.blue, 0.18 * dim, S.glow); }
      else { const j = (k - 1) * r.d2 / 0.7; ripple(g, r.a, j, C.blue, 0.75 * dim, 0.035 * (r.big ?? 1)); D(P(mul(r.a, 1.008), g), z * 1.1, C.blue, dim * (1 - j) ** 0.7, S.dot); }
    } else {
      const j = t - r.ta; const n = norm(sub(f(0.93), mul(o, 1 + ALT))); const [e, m] = tangents(n); const w = r.s * TAU;
      const v = add(add(mul(n, 0.2 + 0.16 * r.s), e, Math.cos(w) * 0.13), m, Math.sin(w) * 0.13);
      const pos = (x) => { const y = 1 - Math.exp(-2.1 * x); let p = add(add(mul(o, 1 + ALT), n, 0.05), v, y * 0.82); p = add(p, o, 0.05 * Math.sin(Math.min(2.4, x * 2.2)) - 0.17 * x * x * 0.55); const l = Math.hypot(...p); return l < 1.004 ? mul(p, 1.004 / l) : p; };
      const a = dim * (1 - clamp(j / 1.45)) ** 1.25; trail(g, pos, Math.max(0, j - 0.16), j, 5, z * 0.42, C.coral, 0.6 * a);
      D(P(pos(j), g), z * lerp(1.15, 0.7, clamp(j)), C.coral, a, S.dot); if (j < 0.22) D(P(pos(0), g), 0.03 * (0.4 + j * 4), C.coral, (1 - j / 0.22) * 0.55 * dim, S.ring, 0.12);
    }
  }

  function setCamera(t) {
    const v = cam.map((f) => f(t)); let [lon, lat, lr, tilt, head, alt, ap] = v; const range = Math.exp(lr);
    if (t > 69.2) lon = spinSale(t);
    // A hand on the camera: slow, tiny, never still.
    const br = 1 - ss(66, 69, t); lon += br * 0.7 * Math.sin(t * 0.31 + 1); lat += br * 0.5 * Math.sin(t * 0.23); head += br * 1.2 * Math.sin(t * 0.19);
    setYaw((-lon * Math.PI) / 180);
    const n = ll(0, lat), [e, no] = tangents(n); const h = (head * Math.PI) / 180, f = add(mul(no, Math.cos(h)), e, Math.sin(h)), ti = (tilt * Math.PI) / 180;
    const T = mul(n, 1 + alt), pos = add(add(T, n, range * Math.cos(ti)), f, -range * Math.sin(ti)); const up = add(mul(f, Math.cos(ti)), n, Math.sin(ti));
    camera.position.set(...pos); camera.up.set(...up); camera.lookAt(...T); camera.updateMatrixWorld();
    U.uFocus.value = range; U.uAper.value = ap;
    const fwd = norm(sub(T, pos)), right = norm(cross(fwd, up)); return { right, up: cross(right, fwd), fwd, pos, T, range };
  }

  function mainScene(t, cb) {
    const out = 1 - ss(66.6, 68, t); if (out <= 0) return;
    /* people */
    people(0, t, (r) => act[r](t), out);
    /* where each copy is */
    const born = (r) => (r === use ? 1 : ss(0, 1, (t - BUD.find((b) => b.r === r).t0) / 0.5));
    const orbU = (r, tt) => { if (r === use) return RP[use]; const b = BUD.find((x) => x.r === r); return slerp(RP[use], RP[r], inOut((tt - b.t0 - 0.45) / (b.t1 - b.t0 - 0.45))); };
    /* pulse, strain */
    const hit = [0, 0, 0, 0, 0]; let no = 0;
    for (const r of reqs) { if (r.t0 > t) break; const d = t - r.ta; if (d < 0 || d > 1) continue; if (r.ok) hit[r.to] += Math.exp(-d * 7); else no += Math.exp(-d * 5); }
    const strain = clamp(no / 14);
    /* threads */
    const net = win(25.2, 45.4, t, 1.6, 1.5) * 0.17 + ss(45, 46, t) * 0.07;
    if (net > 0.002) for (const [a, b] of [[usw, use], [use, eu], [use, sa], [eu, asia], [usw, asia], [sa, eu]]) thread(0, RP[a], RP[b], 0, ss(24.9, 26.6, t), C.blue, net * out);
    /* requests */
    for (const r of reqs) { if (r.t0 > t) break; if (r.end > t) request(0, r, t, orbU, out); }
    /* the lone orb: ignition, strain, the breath before it divides */
    const lead = leaderAt(t);
    for (let r = 0; r < 5; r++) {
      const b = born(r); if (b <= 0) continue; let s = 1 + 0.1 * Math.min(1.6, hit[r]), col = C.blue, u = orbU(r, t), alt = ALT, core = 1;
      if (r === use) {
        s *= lerp(0.86, 1, ss(0, 1.4, t)); const st = strain * (1 - ss(18, 20, t)); s *= 1 - 0.2 * st; col = mix3(C.blue, [0.85, 0.22, 0.17], 0.95 * st); core = 1 - 0.9 * st;
        const j = st * 0.0035; u = add(u, [Math.sin(t * 61) * j, Math.sin(t * 53 + 1) * j, Math.sin(t * 47 + 2) * j]);
        s *= 1 - 0.2 * win(19.2, 20.7, t, 0.9, 0.35) + 0.42 * win(20.35, 22.3, t, 0.4, 1.4);
      } else { const f = BUD.find((x) => x.r === r); const k = clamp((t - f.t0 - 0.45) / (f.t1 - f.t0 - 0.45)); alt = ALT + 0.24 * Math.sin(Math.PI * inOut(k)) * Math.min(1, ang(RP[use], RP[r])); s *= lerp(0.35, 1, b) * (1 + 0.28 * Math.exp(-Math.max(0, t - f.t1) * 4) * (t > f.t1 ? Math.cos((t - f.t1) * 11) : 0));
        if (t < f.t0 + 0.5) { const d = norm(sub(slerp(RP[use], RP[r], 0.2), RP[use])); u = norm(add(RP[use], d, 0.075 * outBack((t - f.t0) / 0.5))); }
        else if (k < 0.12) { const d = norm(sub(slerp(RP[use], RP[r], 0.2), RP[use])); u = norm(mix3(add(RP[use], d, 0.075), slerp(RP[use], RP[r], 0.12), 0)); }
        if (k >= 0.0 && t >= f.t0 + 0.45) { const d = norm(sub(slerp(RP[use], RP[r], 0.2), RP[use])); const kk = inOut(k); u = slerp(norm(add(RP[use], d, 0.075)), RP[r], kk); }
        // the neck that joins it to its parent, thinning until it lets go
        const neck = 1 - ss(f.t0 + 0.3, f.t0 + 1.25, t); if (neck > 0) { const A = mul(RP[use], 1 + ALT), B = mul(u, 1 + alt); lines.seg(P(A), P(B), 0.03 * neck, 0.024 * neck, C.blue, 0.8 * neck, 0.8 * neck); }
        if (k > 0 && k < 1) { let pa = null; for (let i = 0; i <= 10; i++) { const kk = inOut(clamp(k - 0.16 * (1 - i / 10))), h = ALT + 0.24 * Math.sin(Math.PI * kk) * Math.min(1, ang(RP[use], RP[r])), p = P(mul(slerp(RP[use], RP[r], kk), 1 + h)); if (pa) lines.seg(pa, p, 0.012 * (i / 10), 0.012 * (i / 10), C.blue, 0.5 * ((i - 1) / 10) ** 2, 0.5 * (i / 10) ** 2); pa = p; } }
        ripple(0, RP[r], (t - f.t1) / 1.3, C.blue, 0.9, 0.2); ripple(0, RP[r], (t - f.t1 - 0.18) / 1.3, C.blue, 0.5, 0.2);
      }
      if (lead.r === r) col = mix3(col, C.gold, 0.1 * lead.on);
      orb(0, u, { s, col, a: out, core, alt });
    }
    ripple(0, RP[use], (t - 0.2) / 1.5, C.blue, 0.7, 0.16);
    ripple(0, RP[use], (t - 20.65) / 1.4, C.blue, 0.9, 0.3);
    /* reads: the whole neighbourhood glows with answers */
    /* merge rings */
    if (t > M0 - 0.8 && t < 45.4) {
      const same = Math.exp(-Math.max(0, t - SAME) * 2.2) * (t > SAME ? 1 : 0), gone = 1 - ss(44.3, 45.4, t);
      for (let r = 0; r < 5; r++) {
        const c = P(mul(RP[r], 1 + ALT)), size = 0.165 * outBack(ss(M0 - 0.7, M0 + 0.1, t)) * (1 + 0.16 * same) * lerp(0.72, 1, gone); const rot = -0.15 * (t - M0) - 0.9 * ss(SAME - 0.35, SAME + 0.7, t);
        D(c, size, C.blue, 0.13 * gone, S.ring, 0.012, 0, 0.6);
        for (let f = 0; f < 5; f++) {
          const h = heard[r][f]; const g = f === r ? 0.93 * curveFill(t, r) : 0.93 * outCubic((t - h.at) / 0.55); if (g <= 0) continue;
          const fl = f === r ? 0 : Math.exp(-Math.max(0, t - h.at) * 3.5); D(c, size, mix3(HUE[f], C.white, clamp(0.3 * same + 0.3 * fl)), (0.85 + 0.5 * same + 0.4 * fl) * gone, S.sector, (g * TAU) / 5, rot - (f * TAU) / 5, 0.7);
          if (f !== r && t > h.send && t < h.at) { const k = inOut((t - h.send) / (h.at - h.send)), F = (z) => arc(RP[f], RP[r], z, ALT, ALT, 0.24); trail(0, F, Math.max(0, k - 0.24), k, 10, 0.009, HUE[f], 0.9); D(P(F(k)), 0.017, mix3(HUE[f], C.white, 0.35), 1, S.dot); D(P(F(k)), 0.045, HUE[f], 0.4, S.glow); }
        }
        if (same > 0.01) D(c, 0.3, C.pale, 0.35 * same, S.glow);
      }
    }
    /* the leader */
    if (lead.on > 0) {
      const a = lead.on * out; column(0, lead.u, 0.62 * Math.max(0, lead.stand), a, t); crown(0, lead.u, ALT + 0.02 + lead.fly + 0.1 * Math.max(0, lead.stand) * (1 - ss(56.2, 57, t) * 0.75), t, a, 1);
      for (const m of MOVES) { if (t > m.t0 && t < m.t1 + 0.6) { const kk = (t - m.t0) / (m.t1 - m.t0), F = (z) => mul(slerp(RP[m.from], RP[m.to], z), 1 + ALT + 0.02 + Math.sin(Math.PI * z) * 0.16); const k = inOut(kk), k0 = inOut(clamp(kk - 0.3)); trail(0, F, k0, k, 22, 0.016, C.gold, 0.95 * a); }
        ripple(0, RP[m.to], (t - m.t1) / 1.3, C.gold, 1, 0.24); }
      for (const x of exact) {
        const d1 = x.far ? 1.05 : 0.8, t0 = x.ta - d1; if (t < t0 || t > x.ta + 4.2) continue;
        if (t < x.ta) { const F = (z) => arc(x.a, RP[x.L], z, x.far ? ALT : 0.006, ALT, 0.24), k = inOut((t - t0) / d1); trail(0, F, Math.max(0, k - 0.16), k, 6, 0.006, C.white, 0.6 * a); D(P(F(k)), 0.019, C.white, a * clamp((t - t0) * 6), S.diamond, 0, 0, 2); }
        else { const h = 0.17 * (t - x.ta), al = a * clamp(lead.stand) * (1 - ss(0.38, 0.6, h)) * (lead.r === x.L ? 1 : 0); D(P(mul(RP[x.L], 1 + ALT + 0.055 + h)), 0.021, C.white, al, S.diamond, 0, 0, 3); }
      }
    }
    /* the shares */
    if (t > 56) {
      const slot = (r, k, tt) => { const s = stackPos(r, k); return add(mul(RP[r], 1 + ALT + s.h), side(r), s.x); };
      // "sideways" for a column is whatever is sideways to the camera
      const local = (v) => [cy * v[0] - sy * v[2], v[1], sy * v[0] + cy * v[2]]; const sides = RP.map((u) => norm(cross(local(cb.fwd), u))), side = (r) => sides[r];
      const turn = RP.map((u) => { const w = [cy * u[0] + sy * u[2], u[1], -sy * u[0] + cy * u[2]]; return Math.atan2(-dot(w, cb.right), dot(w, cb.up)); });
      for (let r = 0; r < 5; r++) for (let k = 0; k < SHARE[r]; k++) { const a = ss(0, 0.6, t - 57.6 - 0.02 * k) * out; D(P(slot(r, k, t)), 0.0125, C.brown, (r === sa ? 0.8 : 0.4) * a, S.ring, 0.16, 0, 1); }
      for (const x of tickets) {
        if (t < x.pour) continue; const hero = x.hero ? 1.9 : 1; let p, a = out, sz = 0.0143, rot = turn[x.r];
        const pool = (tt) => slot(eu, x.pool, tt), home = (tt) => slot(x.r, x.k, tt), gate = mul(RP[sa], 1 + ALT + 0.09);
        if (x.out && t >= x.out) { // to its buyer, and it stays there
          const k = (t - x.out) / 0.62, from = x.lent ? gate : home(x.out), e = inOut(k), b = mul(x.buyer, 1.012); p = mul(norm(mix3(from, b, e)), lerp(Math.hypot(...from), 1.012, e) + 0.05 * Math.sin(Math.PI * e)); sz *= lerp(x.lent ? hero : 1, 0.72 * (x.hero ? 1.7 : 1), e); rot += e * 3;
          ripple(0, x.buyer, (k - 0.92) / 1.4, C.gold, 0.9, x.hero ? 0.09 : 0.045); if (k > 1) D(P(p), 0.03 * hero, C.gold, 0.35 * out, S.glow);
        } else if (x.lent && t >= x.lent) {
          const k = 0.6 * inOut((t - x.lent) / x.dur) + 0.4 * ss(0, 1, (t - x.lent) / x.dur), F = (z) => { const A = home(x.lent), u = slerp(norm(A), RP[sa], z); return mul(u, lerp(Math.hypot(...A), 1 + ALT + 0.09, z) + 0.2 * Math.sin(Math.PI * z)); }; p = F(k); trail(0, F, Math.max(0, k - 0.14), k, 12, 0.005 * hero, C.gold, 0.75 * out); sz *= lerp(1, hero, clamp((t - x.lent) * 3)); D(P(p), 0.05 * hero, C.gold, 0.4 * out, S.glow); rot += Math.sin(k * Math.PI) * 0.8;
        } else if (x.deal && t < x.deal + 1.15 && t > x.deal) { const k = inOut((t - x.deal) / 1.15), A = pool(x.deal), B = home(x.deal + 1.15); p = mul(slerp(norm(A), norm(B), k), lerp(Math.hypot(...A), Math.hypot(...B), k) + 0.16 * Math.sin(Math.PI * k)); D(P(p), 0.028, C.gold, 0.22 * out, S.glow); }
        else if (x.deal && t <= x.deal || !x.deal) { const k = outBack((t - x.pour) / 0.5, 1.1); p = pool(t); if (!x.deal) p = home(t); p = mul(norm(p), 1 + ALT + (Math.hypot(...p) - 1 - ALT) * k); a *= clamp((t - x.pour) * 6); }
        else p = home(t);
        ticket(P(p), sz * 1.3, a, rot);
      }
      // the empty column, and the request that goes looking
      const e = win(EMPTY, 64.9, t, 0.4, 0.6) * out; if (e > 0) { for (let i = 0; i < 4; i++) { const k = ((t * 0.55 + i / 4) % 1); D(P(mul(RP[sa], 1 + ALT)), 0.06 + 0.12 * k, C.amber, 0.45 * e * (1 - k) * clamp(k * 6), S.ring, 0.02); } }
      const rq = (t - 61.85) / 0.95; if (rq > 0 && rq < 1) { const F = (z) => arc(RP[sa], RP[eu], z, ALT, ALT, 0.24), k = inOut(rq); trail(0, F, Math.max(0, k - 0.2), k, 12, 0.005, C.amber, 0.7); D(P(F(k)), 0.028, C.amber, 1, S.ring, 0.1); }
      ripple(0, RP[eu], (t - 62.75) / 0.9, C.gold, 0.8, 0.14);
    }
  }
  const curveFill = (t, r) => ss(M0 + 0.1 * r, M0 + 2.9 + 0.1 * r, t);

  return function draw(t) {
    t = clamp(t, 0, DURATION - 1e-4);
    const part = ss(66.9, 69.6, t), fall = ss(78.9, 81.0, t), sink = ss(79.4, 81.6, t);
    trim[0] = -0.226 * part; trim[1] = 0.226; const cb = setCamera(t);
    /* globes: ours moves right, a second one arrives from the left */
    centers[0] = add(add([0, 0, 0], cb.right, 1.78 * part * (1 - ss(79.4, 81.4, t))), cb.up, 0.2 * part); centers[0] = add(centers[0], cb.fwd, 3 * ss(79.6, 81.4, t));
    centers[1] = add(add([0, 0, 0], cb.right, -1.78 - 4.2 * (1 - part) - 0.9 * fall), cb.up, 0.2 - 1.6 * inCubic(fall));
    const sd = ll(noon(t), 13), sun = [cy * sd[0] + sy * sd[2], sd[1], -sy * sd[0] + cy * sd[2]];
    const fade = [Math.max(0, 1 - sink), Math.max(0, 1 - fall)].map((x) => x * ss(-0.6, 0.9, t));
    globes.forEach((g, i) => { g.group.visible = i === 0 ? fade[0] > 0.001 : t > 66 && fade[1] > 0.001; g.group.position.set(...centers[i]); g.u.uC.value.set(...centers[i]); g.u.uSun.value.set(...sun); g.u.uYaw.value = yaw + trim[i]; g.u.uFade.value = fade[i]; });
    stars(t);
    mainScene(t, cb);
    if (t > 66.4) sale.draw(t, { cb, centers, P, D, lines, people, orb, request, trail, thread, ripple, column, crown, ticket, fade, C, part });
    fin.uniforms.uExp.value = 1; bloom.strength = 0.3;
    stage.draw();
    return { counters: sale.counters(t) };
  };

  function stars(t) { for (const s of STARS) D(P(mul(s.p, 1)), s.z, s.c, s.a * (0.8 + 0.2 * Math.sin(t * s.f + s.a * 90)), S.glow, 0, 0, 0); }
}
const STARS = []; { const r = rng(9); for (let i = 0; i < 520; i++) STARS.push({ p: mul(norm([gauss(r), gauss(r), gauss(r)]), 24), z: 0.018 + 0.03 * r() ** 4, a: 0.12 + 0.5 * r() ** 3, f: 0.3 + r(), c: r() < 0.25 ? [1, 0.85, 0.7] : [0.75, 0.88, 1] }); }
