// The film as a pure function of time: createFilm(canvas, {trace, land}).render(t).
// Nothing here keeps state between frames; every simulation is computed once at load.
export const DURATION = 88, W = 1920, H = 1080, FPS = 60;

// ---------------------------------------------------------------- maths
const TAU = Math.PI * 2, GA = Math.PI * (3 - Math.sqrt(5));
const clamp = (x, a = 0, b = 1) => (x < a ? a : x > b ? b : x);
const mix = (a, b, k) => a + (b - a) * k;
const io = (x) => ((x = clamp(x)) < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2);
const ios = (x) => ((x = clamp(x)), x * x * (3 - 2 * x));
const out = (x) => 1 - (1 - clamp(x)) ** 3;
const inn = (x) => clamp(x) ** 3;
const back = (x, s = 1.6) => ((x = clamp(x) - 1), 1 + (s + 1) * x * x * x + s * x * x);
const seg = (t, a, b, e = io) => e((t - a) / (b - a));
const win = (t, a, b, fi = 0.5, fo = 0.5) => ios((t - a) / fi) * ios((b - t) / fo); // fade in at a, gone by b
const bump = (x, w) => (x < 0 ? 0 : Math.exp(-x / w) * clamp(x / 0.05)); // strike and decay
const hash = (n, s = 0) => { let t = (Math.imul(n | 0, 0x9e3779b1) ^ Math.imul(s + 1, 0x85ebca6b)) | 0; t = Math.imul(t ^ (t >>> 15), 1 | t); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const gauss = (n, s) => Math.sqrt(-2 * Math.log(1 - hash(n, s) * 0.9999)) * Math.cos(TAU * hash(n, s + 50));
const arc = (a, b, u, lift) => { // quadratic arc; lift is perpendicular offset, positive = up/left of travel
  const mx = (a[0] + b[0]) / 2 + (b[1] - a[1]) * lift, my = (a[1] + b[1]) / 2 - (b[0] - a[0]) * lift, v = 1 - u;
  return [v * v * a[0] + 2 * v * u * mx + u * u * b[0], v * v * a[1] + 2 * v * u * my + u * u * b[1]];
};
const hop = (a, b, u, h) => { const v = 1 - u, my = Math.min(a[1], b[1]) - h; return [mix(a[0], b[0], u), v * v * a[1] + 2 * v * u * my + u * u * b[1]]; };
const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const mixc = (a, b, k) => { a = rgb(a); b = rgb(b); return "#" + a.map((v, i) => Math.round(mix(v, b[i], clamp(k))).toString(16).padStart(2, "0")).join(""); };

// ---------------------------------------------------------------- palette and places
const BG = "#0f1420", GLASS = "#141c2c", BLUE = "#58c4dd", ICE = "#c9eef7", CHALK = "#dfe3ea", CORAL = "#fc6255";
const TAN = "#c69c6d", BROWN = "#a0785a", BRASS = "#f3cc83", GREEN = "#8fce74", LAND = "#40506f";
const place = (lon, lat) => [960 + (lon - 9) * 5.5, 560 - (lat - 20) * 6.4];
const [USE, USW, EU, ASIA, SA] = [0, 1, 2, 3, 4]; // same order as trace.regions
const P = [place(-77.4, 38.9), place(-122, 37.4), place(8.7, 50.1), place(139.7, 35.7), place(-46.6, -23.5)];
const HOME = P[USE];

// ---------------------------------------------------------------- the clock of the film
const T = { rewind: 17, again: 18.9, tau0: 8.6, pair: 26.6, merge: 32, lead: 39.4, sheet: 51, split: 63, real: 64.8, realEnd: 74.6, audit: 74.9, solo: 79.7, fold: 82.8 };
const OFF = T.again - T.tau0;
/** Film time to story time of the first rush: forwards, a fast rewind, forwards again. */
const rush = (t) => (t < T.rewind ? t : t < T.again ? mix(T.rewind, T.tau0, ios((t - T.rewind) / (T.again - T.rewind))) : t - OFF);
const BUD = [null, { a: 19.75, b: 21.6 }, { a: 19.5, b: 21.5 }, { a: 20.2, b: 22.5 }, { a: 19.95, b: 21.9 }];
const READY = [22.2, ...BUD.slice(1).map((b) => b.b - 0.1)];

// camera: [start, end, x, y, zoom]
const CAM = [
  [0, 5, HOME[0] + 6, HOME[1], 3.1], [5.3, 8.4, 930, 545, 1.02], [9.4, 12.6, 640, 475, 1.72], [12.6, 17, 585, 462, 2.02], [17, 19, HOME[0] + 20, HOME[1], 2.25], [20, 22.4, 955, 555, 1.03],
  [T.pair, 28.4, (P[0][0] + P[2][0]) / 2, 408, 2.5], [38.3, 39.9, 955, 560, 1.04], [40.6, 42.1, HOME[0] + 70, HOME[1] + 10, 1.8], [44.4, 46.3, 1190, 520, 1.15], [47.7, 49.4, 958, 430, 1.4], [50.6, 52, 958, 490, 1.55],
  [53.7, 55.5, 955, 560, 1.03], [57.2, 58.7, 850, 603, 1.48], [61.5, 63, 955, 560, 1],
];
function camera(t) {
  let c = [HOME[0] - 4, HOME[1], Math.log(3.5)];
  for (const [a, b, x, y, z] of CAM) { if (t <= a) break; const k = seg(t, a, b); c = [mix(c[0], x, k), mix(c[1], y, k), mix(c[2], Math.log(z), k)]; }
  const z = Math.exp(c[2]);
  return { x: c[0] + (Math.sin(t * 0.43) * 5) / z, y: c[1] + (Math.sin(t * 0.31 + 1) * 4) / z, z: z * (1 + 0.006 * Math.sin(t * 0.27)) };
}

// ---------------------------------------------------------------- the rush: one queue, simulated
const CAP = 190, MU = 9, R0 = 63, PITCH = 13.6, COIL = 15.5;
const spiral = []; // positions along one coil, equal arc steps
{ let a = 0, r = R0; for (let i = 0; i < CAP + 40; i++) { spiral.push([a, r]); const d = PITCH / r; a += d; r += (COIL * d) / TAU; } }
const slotAt = (i) => { i = clamp(i, 0, spiral.length - 1.001); const k = Math.floor(i), f = i - k, a = mix(spiral[k][0], spiral[k + 1][0], f) - 2.2, r = mix(spiral[k][1], spiral[k + 1][1], f); return [HOME[0] + Math.cos(a) * r, HOME[1] + Math.sin(a) * r]; };
const EDGE = spiral[CAP][1] + 7;
const crowdPoint = (r, n) => [P[r][0] + clamp(gauss(n, 11), -2.2, 2.2) * 60 + Math.sign(gauss(n, 11)) * 42, P[r][1] + clamp(gauss(n, 12), -2.2, 2.2) * 44 + Math.sign(gauss(n, 12)) * 26];
const callers = [];
{
  const lone = [[0.95, -330, 60], [2.25, 300, -90], [3.3, -250, -190], [4.1, 310, 110], [4.7, -320, -40], [5.15, 60, 260], [5.5, 280, -160], [5.8, -300, 130]];
  for (const [arr, dx, dy] of lone) callers.push({ arr, dur: 1.5, r: USE, from: [HOME[0] + dx, HOME[1] + dy] });
  const wts = [0.27, 0.19, 0.21, 0.16, 0.17];
  let a = 6.05, n = 10;
  while (a < 24) {
    a += 1 / (5 + 40 * ios((a - 6) / 3));
    let x = hash(n, 1), r = 0; while (r < 4 && (x -= wts[r]) > 0) r++;
    const from = crowdPoint(r, n), d = Math.hypot(from[0] - HOME[0], from[1] - HOME[1]);
    callers.push({ arr: a + hash(n, 2) * 0.2, dur: 0.8 + d / 720, r, from }); n++;
  }
  callers.sort((p, q) => p.arr - q.arr);
  callers.forEach((c, i) => { c.id = i; c.lift = (0.1 + 0.16 * hash(i, 3)) * (c.from[0] < HOME[0] ? 1 : -1) * (c.from[1] > 700 ? -1 : 1); });
}
/** Queue at HOME. In the elastic telling, callers of region r go to their own copy once it is ready. */
function simulate(elastic) {
  let free = 0; const q = [], res = [];
  for (const c of callers) {
    const b = { ...c };
    if (elastic) {
      b.arr += OFF;
      if (b.arr - b.dur > READY[c.r] - 0.5) continue; // born after the copy: drawn by the local traffic
    }
    while (q.length && q[0].leave <= b.arr) q.shift();
    if (q.length >= CAP) { b.refused = true; res.push(b); continue; }
    b.leave = Math.max(b.arr, free) + 0.02; b.served = b.leave;
    if (elastic && c.r !== USE && b.leave > READY[c.r]) { b.leave = Math.max(b.arr, READY[c.r] + 0.1 + hash(c.id, 4) * 0.9); b.moves = true; b.served = b.leave + 0.9; }
    else free = b.leave + 1 / MU;
    q.push(b); q.sort((x, y) => x.leave - y.leave); res.push(b);
  }
  for (const b of res) { // where each one ends its flight
    if (b.refused) { b.th = Math.atan2(b.from[1] - HOME[1], b.from[0] - HOME[0]) + (hash(b.id, 5) - 0.5) * 0.5; b.hit = [HOME[0] + Math.cos(b.th) * EDGE, HOME[1] + Math.sin(b.th) * EDGE]; }
    else b.join = slotAt(res.filter((o) => !o.refused && o.arr < b.arr && o.leave > b.arr).length);
  }
  return res;
}

// ---------------------------------------------------------------- local traffic, once copies exist
const dens = (i, t) => { // callers per second near place i
  const k = (pts) => { let v = pts[0][1]; for (let j = 1; j < pts.length; j++) v = mix(v, pts[j][1], seg(t, pts[j][0] - 0.9, pts[j][0] + 0.9, ios)); return v; };
  return [
    k([[0, 13], [27.2, 0], [39.8, 13], [44.6, 3], [50.8, 2], [54, 0]]), k([[0, 9], [44, 3], [50.8, 2], [54, 0]]), k([[0, 9], [27.2, 0], [39.8, 5], [47.2, 17], [50.4, 3], [54, 0]]),
    k([[0, 7], [43.6, 18], [47.8, 4], [50.8, 2], [54, 0]]), k([[0, 8], [44, 3], [50.8, 2], [54, 0]]),
  ][i];
};
const LMAX = 20;
const local = [];
for (let i = 0; i < 5; i++) for (let n = 0; n < 34 * LMAX; n++) {
  const at = READY[i] - 0.4 + n / LMAX + hash(n, 20 + i) * 0.05, id = 9000 + i * 1000 + n;
  if (hash(id, 1) * LMAX < dens(i, at)) local.push({ i, at, id, from: crowdPoint(i, id) });
}

// ---------------------------------------------------------------- read, merge, exclusive
const reads = Array.from({ length: 22 }, (_, n) => { const i = n % 2 ? EU : USE, side = i === USE ? -1 : 1, a = (hash(n, 31) - 0.5) * 4 + (side < 0 ? Math.PI : 0); return { i, at: 28.3 + n * 0.145 + hash(n, 32) * 0.08, a }; });
const LEFT = [7, 2, 10, 3, 0, 8], RIGHT = [4, 11, 6, 1, 9, 5];
const writes = [...LEFT.map((s, n) => ({ i: USE, s, at: 32.5 + n * 0.37 })), ...RIGHT.map((s, n) => ({ i: EU, s, at: 32.68 + n * 0.35 }))];
const swap0 = 35.5;
const crossing = [...LEFT.map((s, n) => ({ a: USE, b: EU, s, at: swap0 + [3, 0, 5, 1, 4, 2][n] * 0.12, lift: 0.18 + 0.045 * n })), ...RIGHT.map((s, n) => ({ a: EU, b: USE, s, at: swap0 + 0.06 + [2, 5, 0, 4, 1, 3][n] * 0.12, lift: 0.18 + 0.045 * n }))];
const petalAt = (i, s) => { // when slot s of copy i lights up
  if (i === USE || i === EU) return (writes.find((w) => w.i === i && w.s === s) ?? { at: crossing.find((c) => c.b === i && c.s === s).at + 0.65 }).at + 0.45;
  return 38.7 + (i === ASIA ? 0.5 : i === SA ? 0.25 : 0.1) + s * 0.045;
};
const LEAPS = [[USE, 41], [ASIA, 44.7, 46.4], [EU, 47.9, 49.3]];
const stamps = [];
{
  const batch = (i, t0, n, step, srcs) => { for (let k = 0; k < n; k++) stamps.push({ i, k, at: t0 + k * step, step, src: srcs[k % srcs.length], id: stamps.length, arr: t0 - 0.75 + k * step * 0.62 }); };
  batch(USE, 42, 8, 0.33, [EU, USW, ASIA, SA, USW, EU, SA, ASIA]);
  batch(ASIA, 46.55, 5, 0.27, [EU, ASIA, USE, ASIA, SA]);
  batch(EU, 49.45, 5, 0.27, [ASIA, EU, USW, SA, USE]);
}

// ---------------------------------------------------------------- the illustrated ticket sale: 100 tiles
const SHARE = [25, 20, 25, 20, 10]; // by place
const COLS = [[USW, 4], [USE, 5], [SA, 2], [EU, 5], [ASIA, 4]];
const lattice = []; // tile seats inside a cell, centre first
for (let y = -4; y <= 4; y++) for (let x = -4; x <= 4; x++) lattice.push([x * 14.5, y * 11]);
lattice.sort((a, b) => Math.hypot(a[0], a[1] * 1.15) - Math.hypot(b[0], b[1] * 1.15) || a[1] - b[1] || a[0] - b[0]);
const LEND = 8, tiles = [], BUY = [];
{
  let col = 0; const n = [0, 0, 0, 0, 0];
  COLS.forEach(([i, w], run) => { for (let c = 0; c < w; c++, col++) for (let row = 0; row < 5; row++) tiles.push({ i, run, col, row, seat: n[i]++, id: tiles.length }); });
  for (const b of tiles) {
    const last = SHARE[b.i] - 1 - b.seat; // outer seats sell first
    if (b.i === SA) b.sold = 55.75 + last * 0.17;
    else if (b.i === EU && b.seat < LEND) { b.lent = 59.15 + (LEND - 1 - b.seat) * 0.14; b.dock = b.lent + 1.15; b.seat2 = LEND - 1 - b.seat; b.sold = 60.75 + (LEND - 1 - b.seat) * 0.13; }
    else { const m = b.i === EU ? 17 : SHARE[b.i]; const k = last / m; b.sold = 55.9 + (b.i === EU ? 6 : 6.3) * k + hash(b.id, 61) * 0.2; }
    b.at = b.lent ? SA : b.i;
    b.from = crowdPoint(b.at, 700 + b.id); b.to = crowdPoint(b.at, 1700 + b.id);
    b.wait = b.lent ? 57.5 + b.seat2 * 0.13 : 0; // these buyers arrive early and must wait
  }
}

export function createFilm(canvas, { trace, land }) {
  canvas.width = W; canvas.height = H;
  const g = canvas.getContext("2d", { alpha: false });
  const landPts = land.map(([lon, lat]) => place(lon, lat)).filter((p) => p[1] < 1010 && p[0] > -60);
  const plain = simulate(false), elastic = simulate(true);

  // ---- the recorded run, compressed to fit the scene
  const span = trace.soldOutAt + 0.6, toFilm = (s) => T.real + (s / span) * (T.realEnd - T.real - 0.6);
  const SC = 0.53, half = (side, p) => [(side ? 1427 : 493) + (p[0] - 952) * SC, 535 + (p[1] - 590) * 0.74];
  const real = ["plain", "elastic"].map((m, side) => {
    const count = [0, 0, 0, 0, 0], sold = [], reqs = [];
    const rows = trace.req[m].map((r, n) => ({ n, at: toFilm(r[1]), region: r[2], op: r[3], res: r[4], id: r[5] })).sort((a, b) => a.at - b.at);
    for (const r of rows) {
      if (r.op === 2 && r.res === 0) {
        const home = side ? r.region : USE, k = count[home]++, a = k * GA + home, rad = Math.sqrt(48 * 48 + 6.4 * k);
        const c = half(side, P[home]);
        sold.push({ at: r.at, id: r.id, c, p: [c[0] + Math.cos(a) * rad, c[1] + Math.sin(a) * rad], rot: a, spin: hash(r.n, 71) - 0.5 });
      }
      if (r.res < 2) reqs.push(r);
    }
    return { sold, reqs };
  });
  const moves = trace.events.filter((e) => e.kind === "leader_move").map((e) => ({ at: toFilm(e.t), i: trace.regions.indexOf(e.region) }));
  const loans = trace.events.filter((e) => e.kind === "borrow" && !e.detail.startsWith("0 ")).map((e, n) => ({ n, at: toFilm(e.t), i: trace.regions.indexOf(e.region) }));
  const realLeader = (t) => { let i = trace.stats.elastic[0] ? trace.regions.indexOf(trace.stats.elastic[0].leader) : USE, from = i, at = -9; for (const m of moves) { if (m.at > t) break; from = i; i = m.i; at = m.at; } return { from, i, k: seg(t, at, at + 0.55) }; };

  // ---- drawing
  const glowCache = new Map();
  const glowSprite = (col) => { let s = glowCache.get(col); if (!s) { s = document.createElement("canvas"); s.width = s.height = 128; const c = s.getContext("2d"), gr = c.createRadialGradient(64, 64, 0, 64, 64, 64), v = rgb(col).join(","); for (let i = 0; i <= 8; i++) gr.addColorStop(i / 8, `rgba(${v},${((1 - i / 8) ** 2.4).toFixed(3)})`); c.fillStyle = gr; c.fillRect(0, 0, 128, 128); glowCache.set(col, s); } return s; };
  const glow = (x, y, r, col, a) => { if (a <= 0.004) return; g.globalAlpha = Math.min(1, a); g.globalCompositeOperation = "lighter"; g.drawImage(glowSprite(col), x - r, y - r, r * 2, r * 2); g.globalCompositeOperation = "source-over"; g.globalAlpha = 1; };
  const disc = (x, y, r, col, a = 1) => { if (a <= 0.004 || r <= 0.05) return; g.globalAlpha = Math.min(1, a); g.fillStyle = col; g.beginPath(); g.arc(x, y, r, 0, TAU); g.fill(); g.globalAlpha = 1; };
  const ring = (x, y, r, w, col, a = 1) => { if (a <= 0.004 || r <= 0) return; g.globalAlpha = Math.min(1, a); g.strokeStyle = col; g.lineWidth = w; g.beginPath(); g.arc(x, y, r, 0, TAU); g.stroke(); g.globalAlpha = 1; };
  /** A traveller, smeared from where it was a shutter ago. */
  const bead = (p, q, r, col, a = 1, halo = 0.35) => {
    if (a <= 0.01) return;
    if (halo) glow(p[0], p[1], r * 3.6, col, a * halo);
    const d = Math.hypot(p[0] - q[0], p[1] - q[1]);
    if (d < r * 0.4) return disc(p[0], p[1], r, col, a);
    g.globalAlpha = Math.min(1, a * mix(1, 0.5, clamp(d / (r * 14)))); g.strokeStyle = col; g.lineCap = "round"; g.lineWidth = r * 2 * mix(1, 0.72, clamp(d / (r * 14)));
    g.beginPath(); g.moveTo(q[0], q[1]); g.lineTo(p[0], p[1]); g.stroke(); g.globalAlpha = 1;
  };
  const diamond = (x, y, s, rot, a = 1, fill = BRASS) => {
    if (a <= 0.01 || s <= 0) return;
    g.save(); g.translate(x, y); g.rotate(rot + Math.PI / 4); g.globalAlpha = a; const h = s * 0.72;
    g.fillStyle = fill; g.beginPath(); g.roundRect(-h, -h, h * 2, h * 2, h * 0.16); g.fill();
    g.fillStyle = "#fff3d6"; g.globalAlpha = a * 0.55; g.beginPath(); g.moveTo(-h, -h); g.lineTo(h, -h); g.lineTo(-h, h); g.fill();
    g.fillStyle = BG; g.globalAlpha = a * 0.85; g.fillRect(-h * 0.5, -h * 0.09, h, h * 0.18); g.restore();
  };
  const tile = (x, y, w, h, rot = 0, a = 1, lit = 0) => {
    if (a <= 0.01) return;
    g.save(); g.translate(x, y); if (rot) g.rotate(rot); g.globalAlpha = a; g.fillStyle = lit ? mixc(TAN, "#ffe9c4", lit) : TAN;
    if (w > 5) { g.beginPath(); g.roundRect(-w / 2, -h / 2, w, h, w * 0.14); g.fill(); g.fillStyle = "#ecd0a4"; g.globalAlpha = a * 0.55; g.fillRect(-w / 2 + w * 0.12, -h / 2 + h * 0.1, w * 0.76, h * 0.12); g.fillStyle = BG; g.globalAlpha = a * 0.5; g.beginPath(); g.arc(0, h * 0.06, h * 0.17, 0, TAU); g.fill(); }
    else g.fillRect(-w / 2, -h / 2, w, h);
    g.restore();
  };
  const words = (s, x, y, size, a, dy = 0, col = CHALK) => { if (a <= 0.004) return; g.globalAlpha = a; g.fillStyle = col; g.font = `500 ${size}px "Iowan Old Style","Palatino Linotype",Palatino,Georgia,serif`; g.textAlign = "center"; g.textBaseline = "middle"; g.fillText(s, x, y + dy); g.globalAlpha = 1; };
  const say = (t, s, a, b, x, y, size = 84) => { if (t > a && t < b) words(s, x, y, size, win(t, a, b, 0.6, 0.45), (1 - out((t - a) / 0.8)) * 16); };

  /** Cells joined by necks while they divide. Outline = same shapes drawn twice. */
  function membranes(cells, necks, rim, lw) {
    const neckPath = (n, grow) => {
      const { a, b, k } = n, dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy); if (d < 1) return;
      const ux = dx / d, uy = dy / d, ra = a.r + grow, rb = b.r + grow, w = Math.max(0, Math.min(a.r, b.r) * k) + grow * (k > 0 ? 1 : 0), an = 0.95, ca = Math.cos(an), sa = Math.sin(an);
      const pt = (c, r, s, dir) => [c.x + dir * ux * ca * r - uy * sa * r * s, c.y + dir * uy * ca * r + ux * sa * r * s];
      const m = [(a.x + ux * a.r + b.x - ux * b.r) / 2, (a.y + uy * a.r + b.y - uy * b.r) / 2];
      const [p1, p2, q1, q2] = [pt(a, ra, 1, 1), pt(b, rb, 1, -1), pt(b, rb, -1, -1), pt(a, ra, -1, 1)];
      g.beginPath(); g.moveTo(...p1); g.quadraticCurveTo(m[0] - uy * w * 0.35, m[1] + ux * w * 0.35, ...p2); g.lineTo(...q1); g.quadraticCurveTo(m[0] + uy * w * 0.35, m[1] - ux * w * 0.35, ...q2); g.closePath(); g.fill();
    };
    for (const [grow, inner] of [[0, false], [-lw, true]]) {
      for (const c of cells) { g.globalAlpha = c.a ?? 1; g.fillStyle = inner ? GLASS : c.rim ?? rim; g.beginPath(); g.arc(c.x, c.y, Math.max(0, c.r + grow), 0, TAU); g.fill(); }
      g.globalAlpha = 1; for (const n of necks) if (n.k > 0) { g.fillStyle = inner ? GLASS : rim; neckPath(n, grow); }
    }
  }

  const bgImage = document.createElement("canvas"); bgImage.width = W; bgImage.height = H;
  { // quiet gradient, dithered so H.264 does not band it
    const c = bgImage.getContext("2d"), im = c.createImageData(W, H), d = im.data;
    for (let y = 0, o = 0, n = 1; y < H; y++) for (let x = 0; x < W; x++, o += 4) {
      const v = Math.max(0, 1 - Math.hypot((x - 960) / 1150, (y - 500) / 760)); n = (Math.imul(n, 1103515245) + 12345) | 0; const e = ((n >>> 16) & 255) / 255 - 0.5;
      d[o] = 12.5 + v * 5.5 + e; d[o + 1] = 16.5 + v * 8 + e; d[o + 2] = 27 + v * 13 + e; d[o + 3] = 255;
    }
    c.putImageData(im, 0, 0);
  }

  const sun = (t) => { // where it is evening, so where the crowd is
    let p = [P[USE][0], P[USE][1]]; const go = (a, b, i) => { const k = seg(t, a, b, ios); p = [mix(p[0], P[i][0], k), mix(p[1], P[i][1], k)]; }; go(42.8, 45, ASIA); go(46.6, 48.4, EU); return p; };

  function drawLand(t, a, xf, dotR, warm) {
    if (a <= 0.01) return; const s = sun(t);
    g.fillStyle = LAND; g.globalAlpha = a; g.beginPath();
    const hot = [];
    for (const p of landPts) { const q = xf ? xf(p) : p; if (warm > 0.01) { const d = Math.hypot(p[0] - s[0], p[1] - s[1]); if (d < 330) { hot.push([q, (1 - d / 330) ** 1.5]); continue; } } g.moveTo(q[0] + dotR, q[1]); g.arc(q[0], q[1], dotR, 0, TAU); }
    g.fill(); for (const [q, k] of hot) disc(q[0], q[1], dotR * (1 + 0.5 * k * warm), mixc(LAND, BRASS, k * 0.75 * warm), a); g.globalAlpha = 1;
  }

  // ---- beats 1 to 3: the rush
  function rushBeads(t, tau, list, tt, dtau) {
    const live = list.filter((b) => !b.refused && b.arr <= tt + 0.01 && b.leave > tt - 0.3);
    const index = (b, at) => { let s = 0; for (const o of live) { if (o.arr >= b.arr) break; if (o !== b) s += 1 - ios((at - o.leave) / 0.13); } return s; };
    const flight = (b, at) => { const x = clamp((at - (b.arr - b.dur)) / b.dur), u = 1 - (1 - x) ** 1.3; const end = b.refused ? b.hit : b.join; return arc(b.from, end, u, b.lift); };
    for (const b of list) {
      const born = b.arr - b.dur; if (tt < born || tt > (b.refused ? b.arr + 1.4 : b.served + 2)) continue;
      const fade = ios((tt - born) / 0.25);
      if (b.refused) {
        const th = b.th;
        if (tt < b.arr) { bead(flight(b, tt), flight(b, tt - dtau), 4.6, CHALK, fade * 0.95); continue; }
        const x = tt - b.arr, go = th + (hash(b.id, 6) - 0.5) * 2.1, D = 90 + 170 * hash(b.id, 7), at = (s) => { const k = out(s / 1.25); return [b.hit[0] + Math.cos(go) * D * k, b.hit[1] + Math.sin(go) * D * k + 26 * k * k]; };
        ring(b.hit[0], b.hit[1], 4 + 18 * out(x / 0.35), 2, CORAL, 0.8 * (1 - clamp(x / 0.35)));
        bead(at(x), at(Math.max(0, x - dtau)), 4.6 * (1 + 0.3 * bump(x, 0.1)), CORAL, 1 - inn(x / 1.3), 0.45); continue;
      }
      if (tt < b.arr) { bead(flight(b, tt), flight(b, tt - dtau), 4.6, CHALK, fade * 0.95); continue; }
      if (tt < b.leave) { const settle = ios((tt - b.arr) / 0.2), s = slotAt(index(b, tt)); bead(settle < 1 ? [mix(b.join[0], s[0], settle), mix(b.join[1], s[1], settle)] : s, settle < 1 ? b.join : s, 4.6, CHALK, 0.95, 0.12); continue; }
      const s0 = slotAt(0);
      if (b.moves) { // its own copy has arrived: go there instead
        const x = (tt - b.leave) / 0.9, dst = P[b.r]; if (x < 1) { const s = slotAt(Math.min(40, index(b, b.leave))); const u = (v) => arc(s, dst, ios(v), b.lift); bead(u(x), u(x - dtau / 0.9), 4.6 * (1 - 0.6 * inn(x)), CHALK, 1); } 
        continue;
      }
      const x = tt - b.leave;
      if (x < 0.24) { const u = inn(x / 0.24 + 0.15); bead([mix(s0[0], HOME[0], u), mix(s0[1], HOME[1], u)], s0, 4.6 * (1 - 0.5 * u), CHALK, 1 - u * 0.5); }
      else if (x < 1.7) { const back = b.id < 8 ? b.from : [HOME[0] + (b.from[0] - HOME[0]) * 0.55, HOME[1] + (b.from[1] - HOME[1]) * 0.55 - 30]; const u = (v) => arc(HOME, back, 0.02 + 0.98 * (1 - (1 - clamp(v / 1.4)) ** 2.2), b.lift * -1.2); bead(u(x - 0.24), u(x - 0.24 - dtau), 4.8, BLUE, (1 - inn((x - 0.24) / 1.45)), 0.9); }
    }
  }
  const load = (tt, list) => { let n = 0; for (const b of list) if (!b.refused && b.arr <= tt && b.leave > tt) n++; return n / CAP; };
  const beat = (tt, list) => { let v = 0; for (const b of list) if (!b.refused && !b.moves && b.leave + 0.2 <= tt && b.leave > tt - 1) v = Math.max(v, bump(tt - b.leave - 0.2, 0.16)); return v; };

  // ---- the five cells
  function cellState(t, tt, list) {
    const hot = t < 23 ? load(tt, list) : 0, pl = t < 23 ? beat(tt, list) : 0;
    const grown = 46 + 10 * seg(t, 22, 24) + 6 * win(t, 27, 40.2, 1.4, 1.4) + 4 * win(t, 54.3, 62.6, 1.2, 0.8);
    const cells = [{ i: USE, x: HOME[0], y: HOME[1], r: grown + 2.5 * pl, a: 1 }], necks = [];
    cells[0].heat = t < T.again ? ios(hot * 1.15) : hot * (1 - ios((t - 18.9) / 0.6));
    if (t > 11 && t < 18) { const j = ios((hot - 0.55) / 0.4) * 1.6; cells[0].x += Math.sin(t * 61) * j; cells[0].y += Math.cos(t * 53) * j; }
    if (t > 19.05 && t < 20.6) { const s = win(t, 19.05, 20.6, 0.5, 0.9); cells[0].r += s * 9 + Math.sin((t - 19) * 13) * 1.6 * s; }
    if (t > BUD[EU].a) for (const i of [EU, USW, SA, ASIA]) {
      const b = BUD[i]; if (t < b.a) continue;
      const k = seg(t, b.a, b.b), p = arc(HOME, P[i], k, i === SA || i === USW ? 0.05 : -0.0 - 0.1 * (i === ASIA ? -1 : -1)), d = Math.hypot(p[0] - HOME[0], p[1] - HOME[1]);
      const land_ = t - b.b, wob = land_ > -0.2 ? Math.exp(-Math.max(0, land_) * 5) * Math.sin(land_ * 22) * 3 : 0;
      const c = { i, x: p[0], y: p[1], r: mix(30, grown, ios(d / 200)) + wob, a: 1, heat: 0, d }; cells.push(c);
      necks.push({ a: cells[0], b: c, k: 1.5 * (1 - d / 172) });
      if (d > 150 && k < 1) { const f = 1 - ios((d - 150) / 180); g.globalAlpha = 0.6 * f; g.strokeStyle = BLUE; g.lineWidth = 1.6; g.beginPath(); g.moveTo(HOME[0], HOME[1]); g.lineTo(p[0], p[1]); g.stroke(); g.globalAlpha = 1; }
    }
    return { cells, necks };
  }
  const leader = (t) => { // {p, s, home}: one diamond, always in one place
    if (t < LEAPS[0][1]) return null; let i = USE;
    for (const [to, a, b] of LEAPS.slice(1)) { if (t >= b) i = to; else if (t >= a) { const k = seg(t, a, b); return { p: hop(P[i], P[to], k, 210), flying: Math.sin(Math.PI * k), i: -1 }; } }
    return { p: P[i], flying: 0, i };
  };

  function worldScene(t) {
    const c = camera(t), tau = rush(t), dt = 0.5 / FPS, before = t < T.again, tt = before ? tau : t, dtau = before && t > T.rewind ? tau - rush(t - 0.02) : dt * 1.4, list = before ? plain : elastic;
    g.setTransform(c.z, 0, 0, c.z, W / 2 - c.x * c.z, H / 2 - c.y * c.z);
    const leaderT = win(t, 41, 63, 1.5, 1.5);
    drawLand(t, 0.25 + 0.75 * seg(t, 5.5, 9) - 0.45 * win(t, T.pair, 40, 1.5, 1.5) - 0.35 * win(t, 51, 55, 1, 1), null, 2.4, leaderT);
    const s = sun(t); glow(s[0], s[1], 380, BROWN, 0.26 * leaderT);
    const { cells, necks } = cellState(t, tt, list), L = leader(t);

    if (t < 26) rushBeads(t, tau, list, tt, dtau);
    // glow under each cell
    for (const k of cells) { const col = mixc(BLUE, CORAL, k.heat); glow(k.x, k.y, k.r * 2.6, col, 0.34 + 0.2 * k.heat); }
    // local callers
    if (t > 20) for (const b of local) {
      const x = t - b.at; if (x < 0 || x > 1.75) continue; const q = P[b.i], a = Math.atan2(b.from[1] - q[1], b.from[0] - q[0]), rr = 58, hit = [q[0] + Math.cos(a) * rr, q[1] + Math.sin(a) * rr];
      const path = (v) => (v < 0.7 ? arc(b.from, hit, clamp(v / 0.7) ** 1.25, 0.14) : arc(hit, [q[0] + (b.from[0] - q[0]) * 1.12, q[1] + (b.from[1] - q[1]) * 1.12], out((v - 0.7) / 1.05), 0.2));
      bead(path(x), path(x - dt * 2), 5, x < 0.7 ? CHALK : BLUE, x < 0.7 ? ios(x / 0.2) * 0.9 : 1 - inn((x - 0.7) / 1.05), x < 0.7 ? 0.2 : 0.7);
      if (x > 0.7) ring(q[0], q[1], 57 + 13 * out((x - 0.7) / 0.5), 1.4, BLUE, 0.3 * (1 - clamp((x - 0.7) / 0.5)));
    }
    if (t > 27.5 && t < 40.5) pairBack(t, dt);
    if (t > 41 && t < 52) stampsDraw(t, dt);
    if (t > 57.4 && t < 62) borrowPath(t);

    membranes(cells, necks, mixc(BLUE, CORAL, cells[0].heat), 3.2);
    // nuclei
    const nuc = 1 - win(t, 54.2, 62.6, 0.7, 0.4);
    for (const k of cells) {
      const isL = L && L.i === k.i ? seg(t, 41, 41.8) : 0, col = mixc(BLUE, CORAL, k.heat), pulse = k.i === USE && t < 23 ? beat(tt, list) : 0, a = nuc * (1 - isL) * (t < 20 ? 1 : 1 - 0.35 * leaderT);
      glow(k.x, k.y, 34 + 16 * pulse, col, 0.9 * a); disc(k.x, k.y, 9 + 4 * pulse + Math.sin(t * 2 + k.i) * 0.5, mixc(ICE, CORAL, k.heat * 0.8), a);
    }
    if (t > 32 && t < 42) flowers(t, cells);
    if (t > 27.5 && t < 40.5) pairFront(t, dt);
    if (t > T.sheet - 0.2 && t < 63.6) ticketSale(t, dt, cells);
    if (L) {
      const badge = seg(t, 54, 55) , y = L.p[1] - badge * 58, turn = stampTurn(t), s0 = back((t - 41) / 0.7) * (17 + 7 * L.flying) * (1 - 0.25 * badge) * (1 + 0.35 * win(t, 50.7, 52.6, 0.7, 0.9));
      if (L.flying > 0) { const [, a, b] = LEAPS.find((l) => l[2] && t >= l[1] && t < l[2]), f = t > 47 ? ASIA : USE, to = t > 47 ? EU : ASIA; for (let j = 1; j < 26; j++) { const kk = seg(t - j * 0.018, a, b); const p = hop(P[f], P[to], kk, 210); if (kk > 0) disc(p[0], p[1], 5 * (1 - j / 26), BRASS, 0.22 * (1 - j / 26)); } }
      else for (const [i, , b] of LEAPS.slice(1)) if (L.i === i) ring(P[i][0], P[i][1], 40 + 90 * out((t - b) / 0.9), 2.4, BRASS, 0.8 * (1 - clamp((t - b) / 0.9)));
      glow(L.p[0], y, 70, BRASS, 0.55 * clamp(s0 / 17)); diamond(L.p[0], y, s0, turn + L.flying * 0.0);
    }
    g.setTransform(1, 0, 0, 1, 0, 0);
  }

  // ---- read and merge
  const petal = (i, s, spin = 0) => { const a = (s / 12) * TAU - Math.PI / 2 + spin; return [P[i][0] + Math.cos(a) * 30, P[i][1] + Math.sin(a) * 30, a]; };
  function pairBack(t, dt) {
    for (const r of reads) {
      const x = t - r.at; if (x < 0 || x > 1.4) continue; const c = P[r.i], at = (d) => [c[0] + Math.cos(r.a) * d, c[1] + Math.sin(r.a) * d], D = (v) => (v < 0.55 ? mix(215, 64, clamp(v / 0.55) ** 1.2) : mix(64, 240, out((v - 0.55) / 0.85) * 0.9));
      const p = at(D(x)); if (x < 0.55) { ring(p[0], p[1], 5.2, 1.8, CHALK, ios(x / 0.15)); } else { bead(p, at(D(x - dt * 2)), 5.4, BLUE, 1 - inn((x - 0.55) / 0.85), 0.95); ring(c[0], c[1], 63 + 13 * out((x - 0.55) / 0.55), 1.6, BLUE, 0.5 * (1 - clamp((x - 0.55) / 0.55))); }
    }
  }
  function pairFront(t, dt) {
    for (const w of writes) { // order-free writes: a bead comes in and becomes a mark
      const x = t - w.at + 0.45; if (x < 0 || x > 0.92) continue; const side = w.i === USE ? -1 : 1, a = (hash(w.s, 41) - 0.5) * 3 + (side < 0 ? Math.PI : 0), from = [P[w.i][0] + Math.cos(a) * 220, P[w.i][1] + Math.sin(a) * 200], to = petal(w.i, w.s);
      const u = (v) => arc(from, to, ios(v / 0.9), 0.12 * side); bead(u(x), u(x - dt * 2), 5.6, GREEN, ios(x / 0.15), 0.7);
    }
    for (const m of crossing) { const x = (t - m.at) / 1.1; if (x < 0 || x > 1) continue; const a = petal(m.a, m.s), b = petal(m.b, m.s), u = (v) => arc(a, b, io(v), m.lift); for (let j = 6; j >= 1; j--) { const p = u(x - j * 0.012); disc(p[0], p[1], 5 * (1 - j / 8), GREEN, 0.14); } bead(u(x), u(x - 0.01), 5.4, GREEN, 1, 0.8); }
  }
  function flowers(t, cells) {
    const gone = seg(t, 40.4, 41.2), spin = (seg(t, 37.7, 38.6) * TAU) / 12 + seg(t, 40.2, 41.2) * 0.9;
    for (const c of cells) { const all = c.i === USE || c.i === EU ? bump(t - 37.55, 0.35) : 0; glow(c.x, c.y, 90, GREEN, 0.5 * all);
      for (let s = 0; s < 12; s++) {
        const show = seg(t, 32, 32.7) * (1 - gone), at = petalAt(c.i, s), k = back((t - at) / 0.4), [px, py, a] = petal(c.i, s, spin), f = 1 - gone, x = mix(c.x, px, f), y = mix(c.y, py, f);
        g.save(); g.translate(x, y); g.rotate(a); g.lineCap = "round";
        g.globalAlpha = 0.5 * show; g.strokeStyle = "#3a4a66"; g.lineWidth = 6.5; g.beginPath(); g.moveTo(-6, 0); g.lineTo(6, 0); g.stroke();
        if (t > at) { g.globalAlpha = show; g.strokeStyle = mixc(GREEN, "#f2ffe9", bump(t - at, 0.25) + all * 0.8); g.lineWidth = 6.5 * clamp(k, 0, 1.3); g.beginPath(); g.moveTo(-6 * k, 0); g.lineTo(6 * k, 0); g.stroke(); }
        g.restore();
      } }
    g.globalAlpha = 1;
  }

  // ---- exact work: one at a time through the leader
  const stampTurn = (t) => { let a = 0; for (const s of stamps) a += out((t - s.at) / 0.2) * (Math.PI / 2); return a; };
  function stampsDraw(t, dt) {
    for (const s of stamps) {
      const c = P[s.i], x = t - s.at, born = s.arr - 1; if (t < born || x > 1.5) continue;
      const slot = (at) => { let k = 0; for (const o of stamps) if (o.i === s.i && o.k <= s.k) k += 1 - ios((at - o.at + 0.16) / 0.16); return [c[0], c[1] - 46 - k * 26]; };
      let p, a = 1;
      if (t < s.arr) p = arc(P[s.src], slot(s.arr), io((t - born) / 1), 0.16 * (P[s.src][0] < c[0] ? 1 : -1)); else if (x < -0.16) p = slot(t); else if (x < 0) p = [c[0], mix(c[1] - 46, c[1] - 6, ios((x + 0.16) / 0.16))]; else { p = [c[0], c[1] + 8 + 170 * (x / 1.5)]; a = (1 - inn(x / 1.5)) * ios(x / 0.12); }
      a *= ios((t - born) / 0.25); if (x > 0) { glow(p[0], p[1], 22, BRASS, 0.5 * a); diamond(p[0], p[1], 9, 0, a); }
      else { g.save(); g.globalAlpha = a; g.translate(p[0], p[1]); g.rotate(Math.PI / 4); g.strokeStyle = BRASS; g.lineWidth = 2; g.strokeRect(-5.6, -5.6, 11.2, 11.2); g.restore(); }
    }
  }

  // ---- one hundred tickets, divided
  function borrowPath(t) {
    const k = seg(t, 58.2, 59.0, ios), f = 1 - seg(t, 60.4, 61.2, ios); g.globalAlpha = 0.75 * f; g.fillStyle = CHALK;
    for (let j = 1; j < 34; j++) { const u = j / 34; if (u > k) break; const p = arc(P[SA], P[EU], u, 0.16); disc(p[0], p[1], 2 + 3 * bump((k - u) * 4, 0.3), CHALK, 0.6 * f); } g.globalAlpha = 1;
  }
  const seatAt = (i, n) => [P[i][0] + lattice[n][0], P[i][1] + lattice[n][1]];
  function ticketSale(t, dt, cells) {
    const LEADER = P[EU], dry = win(t, 57.2, 60.6, 0.6, 0.6);
    // empty seats stay visible
    for (let i = 0; i < 5; i++) for (let n = 0; n < SHARE[i]; n++) { const a = win(t, 55.2, 62.6, 0.6, 0.7) * (i === SA && n < LEND ? 0.55 + 0.45 * dry * (0.5 + 0.5 * Math.sin(t * 7 - n * 0.5)) : 0.5), p = seatAt(i, n); g.globalAlpha = a; g.strokeStyle = i === SA ? "#7d8aa6" : "#46536e"; g.lineWidth = 1; g.strokeRect(p[0] - 5.4, p[1] - 3.9, 10.8, 7.8); } g.globalAlpha = 1;
    for (const b of tiles) {
      const gap = [-54, -27, 0, 27, 54][b.run] * seg(t, 52.9, 53.6), sheet = [LEADER[0] + (b.col - 9.5) * 25 + gap, 545 + (b.row - 2) * 20.5];
      const t0 = T.sheet + 0.15 + (Math.abs(b.col - 9.5) * 0.045 + b.row * 0.04), k1 = (t - t0) / 0.75; if (k1 < 0) continue;
      const f0 = 53.75 + [0, 0.12, 0.3, 0.06, 0.2][b.run] + (b.row + b.col % 5) * 0.022, k2 = seg(t, f0, f0 + 1.25);
      let p = arc(LEADER, sheet, back(k1, 1.1), 0.06 * Math.sign(b.col - 9.5)), w = 21 * out(k1), rot = (1 - out(k1)) * 1.2, a = 1, lit = bump(t - t0 - 0.7, 0.2);
      if (k2 > 0) { const seat = seatAt(b.i, b.seat); p = arc(sheet, seat, k2, 0.14 * (b.run < 2 ? -1 : 1)); w = mix(21, 11, k2); rot = Math.sin(Math.PI * k2) * 0.35 * (hash(b.id, 66) - 0.5); }
      if (b.lent && t > b.lent) { const k = seg(t, b.lent, b.dock), s = seatAt(EU, b.seat), d = seatAt(SA, b.seat2), pth = (kk) => arc(s, d, kk, -0.16); p = pth(k); w = 11 + 12 * Math.sin(Math.PI * k); rot = Math.sin(Math.PI * k) * 0.5; lit = 0.7 * Math.sin(Math.PI * clamp(k)); if (k > 0 && k < 1) { glow(p[0], p[1], 30, TAN, 0.6); } }
      // its buyer
      const seat = b.lent ? seatAt(SA, b.seat2) : seatAt(b.i, b.seat), x = t - b.sold;
      if (b.wait && t < b.sold && t > b.wait - 0.7) { const a0 = 0.5 + b.seat2 * 0.42, hold = [P[SA][0] + Math.cos(a0) * 82, P[SA][1] + Math.sin(a0) * 82 + Math.sin(t * 5 + b.id) * 1.6], u = seg(t, b.wait - 0.7, b.wait, ios), v = seg(t, b.sold - 0.28, b.sold, inn); const q = arc(b.from, hold, u, 0.1); bead([mix(q[0], seat[0], v), mix(q[1], seat[1], v)], q, 5, CHALK, ios((t - b.wait + 0.7) / 0.2), 0.3); }
      else if (!b.wait && x < 0 && x > -0.6) { const u = (v) => arc(b.from, seat, clamp((v + 0.6) / 0.6) ** 1.3, 0.12); bead(u(x), u(x - dt * 2), 5, CHALK, ios((x + 0.6) / 0.15), 0.25); }
      if (x > 0) { if (x > 1.25) continue; const u = 0.06 + 0.94 * out(x / 1.25), e = [seat[0] + (b.to[0] - P[b.at][0]) * 1.15, seat[1] + (b.to[1] - P[b.at][1]) * 1.15]; p = arc(seat, e, u, 0.12); w = 11 + 5 * out(x / 0.3); rot = (hash(b.id, 67) - 0.5) * 1.4 * u; a = 1 - inn(x / 1.25); lit = bump(x, 0.2); glow(p[0], p[1], 20, BLUE, 0.6 * a); tile(p[0], p[1], w, w * 0.72, rot, a, lit); disc(p[0], p[1], 3, BLUE, a); continue; }
      tile(p[0], p[1], w, w * 0.72, rot, a * clamp(k1 * 6), lit);
    }
  }

  // ---- the recorded run, both sides, then the count
  const GX = [500, 1420], GY = 455, PX = 13, PY = 9.8;
  const gridCell = (side, id, cx, cy, s) => [cx + ((id % 60) - 29.5) * PX * s, cy + (Math.floor(id / 60) - 24.5) * PY * s];
  for (const [side, r] of real.entries()) for (const b of r.sold) { const x = (b.id % 60) / 60, y = Math.floor(b.id / 60) / 50; b.go = T.audit + (side ? 0.0 : 0.0) + (x * 0.55 + y * 0.75) * 1.5 + hash(b.id, 80 + side) * 0.3; }
  const comma = (n) => String(n).replace(/\B(?=(\d{3})+$)/g, ",");

  function realScene(t) {
    const inn_ = seg(t, T.split - 0.4, T.split + 1.4), c = camera(t), away = seg(t, T.audit - 0.2, T.audit + 0.9), dt = 0.5 / FPS;
    for (let side = 0; side < 2; side++) {
      // both worlds start as the one we were in, and part like everything else here
      const full = (p) => [W / 2 + (p[0] - c.x) * c.z, H / 2 + (p[1] - c.y) * c.z], xf = (p) => { const a = full(p), b = half(side, p); return [mix(a[0], b[0], inn_), mix(a[1], b[1], inn_)]; };
      const sc = mix(c.z, SC, inn_), A = 1 - away, R = real[side];
      drawLand(t, 0.9 * A * (inn_ < 1 ? mix(0.5, 1, inn_) : 1), xf, mix(2.1, 1.5, inn_), 0);
      const cells = [], necks = [];
      const fold = side ? 0 : seg(t, T.split - 0.2, T.split + 1.2);
      for (let i = 0; i < 5; i++) { const p = xf(i ? [mix(P[i][0], HOME[0], fold), mix(P[i][1], HOME[1], fold)] : HOME); cells.push({ i, x: p[0], y: p[1], r: 56 * mix(c.z, 0.74, inn_) * (1 - 0.6 * (i ? inn(fold) : 0)) * (1 - 0.999 * away), a: 1 }); }
      if (!side) for (let i = 1; i < 5; i++) { const d = Math.hypot(cells[i].x - cells[0].x, cells[i].y - cells[0].y) / sc; necks.push({ a: cells[0], b: cells[i], k: (fold > 0 && fold < 0.995 && d > 8 ? 1 : 0) * 1.4 * (1 - d / 172) }); }
      const hot = side ? 0 : seg(t, T.real + 0.6, T.real + 1.6);
      for (const k of cells) glow(k.x, k.y, k.r * 2.6, mixc(BLUE, CORAL, hot), 0.36);

      // every request of the run
      if (t > T.real - 0.6 && t < T.audit + 1) for (const r of R.reqs) {
        const x = t - r.at; if (x < -0.42 || x > 0.62) continue; const home = half(side, side ? P[r.region] : HOME), from = half(side, crowdPoint(r.region, 20000 + r.n)), th = Math.atan2(from[1] - home[1], from[0] - home[0]) + (hash(r.n, 90) - 0.5) * 0.3, rr = 46, hit = [home[0] + Math.cos(th) * rr, home[1] + Math.sin(th) * rr];
        if (x < 0) { const u = (v) => arc(from, hit, clamp((v + 0.42) / 0.42) ** 1.2, 0.14 * (hash(r.n, 91) > 0.5 ? 1 : -1)); bead(u(x), u(x - dt * 2), 2.7, CHALK, 0.75 * ios((x + 0.42) / 0.12), 0); }
        else if (r.res === 1) { const go = th + (hash(r.n, 92) - 0.5) * 2, D = 45 + 125 * hash(r.n, 93), at = (v) => { const k = out(v / 0.62); return [hit[0] + Math.cos(go) * D * k, hit[1] + Math.sin(go) * D * k]; }; bead(at(x), at(Math.max(0, x - dt * 2)), 3.1, CORAL, 0.95 * (1 - inn(x / 0.62)), side ? 0.3 : 0.12); }
        else if (r.op !== 2) { const at = (v) => { const k = out(v / 0.5); return [mix(hit[0], from[0], k * 0.8), mix(hit[1], from[1], k * 0.8)]; }; if (x < 0.5) bead(at(x), at(Math.max(0, x - dt * 2)), 2.8, BLUE, 0.8 * (1 - inn(x / 0.5)), 0.25); }
      }
      const LD = side ? realLeader(t) : null;
      if (side && t < T.audit + 0.5) for (const l of loans) { const x = (t - l.at + 0.1) / 0.4; if (x < 0 || x > 1) continue; const L = realLeader(l.at); if (L.i === l.i) continue; const a = half(1, P[L.i]), b = half(1, P[l.i]), p = arc(a, b, ios(x), 0.16), q = arc(a, b, ios(x - 0.12), 0.16); bead(p, q, 2.6, TAN, 0.95 * Math.sin(Math.PI * clamp(x)) ** 0.5 * A, 0.8); }

      const aCells = 1 - inn(away); if (aCells > 0.01) { membranes(cells.filter((k) => k.r > 1), necks, mixc(BLUE, CORAL, hot), 3.2 * mix(1, 0.72, inn_)); for (const k of cells) disc(k.x, k.y, 9 * mix(c.z, 0.85, inn_) * aCells, mixc(ICE, CORAL, hot * 0.8), side && LD.i === k.i && t > T.real - 0.3 ? 0 : 1); }
      if (side) { const a = xf(P[t < T.real - 0.3 ? mix(0, 0, 0) || EU : LD.from]), q0 = seg(t, T.split + 0.5, T.real - 0.2), b0 = xf(P[EU]), h0 = xf(P[realLeader(T.real - 0.5).i]); let p = t < T.real ? hop(b0, h0, q0, 60 * inn_) : hop(half(1, P[LD.from]), half(1, P[LD.i]), LD.k, 60); if (LD.from === LD.i && t >= T.real) p = half(1, P[LD.i]); const y = p[1] - 58 * sc * (1 - seg(t, T.split - 0.2, T.split + 0.6)); glow(p[0], y, 34, BRASS, 0.55 * aCells); diamond(p[0], y, mix(13, 16, inn_) * aCells, 0); }

      // the count: the same grid for both, ticket n belongs in place n
      const solo = side ? seg(t, T.solo - 0.4, T.solo + 1.1) : 0, dim = side ? 0 : seg(t, T.solo - 0.5, T.solo + 0.5), fold2 = side ? seg(t, T.fold, T.fold + 1.35) : 0;
      const cx = mix(GX[side], 960, solo), cy = mix(GY, 470, solo) + (side ? 0 : dim * 70), gs = mix(1, 1.42, solo);
      const ga = seg(t, T.audit - 0.1, T.audit + 1, ios) * (1 - dim) * (1 - seg(t, T.fold - 0.3, T.fold + 0.3));
      if (ga > 0.01) { g.globalAlpha = 0.75 * ga; g.strokeStyle = "#33405a"; g.lineWidth = 1; g.beginPath(); for (let id = 0; id < 3000; id++) { const p = gridCell(side, id, cx, cy, gs); g.rect(p[0] - 4.4 * gs, p[1] - 3.1 * gs, 8.8 * gs, 6.2 * gs); } g.stroke(); g.globalAlpha = 1; }
      let landed = 0;
      for (const b of R.sold) {
        if (t < b.at) break; const k0 = out((t - b.at) / 0.55), kg = seg(t, b.go, b.go + 0.85); if (t > b.go + 0.7) landed++;
        let p = [mix(b.c[0], b.p[0], k0), mix(b.c[1], b.p[1], k0)], w = 3.8, h = 2.8, rot = b.rot + b.spin * t * 0.15, lit = bump(t - b.at, 0.15), a = 1 - dim;
        if (kg > 0) { const q = gridCell(side, b.id, cx, cy, gs); p = arc(p, q, kg, 0.13 * (b.spin > 0 ? 1 : -1)); const rr = ((rot + Math.PI / 2) % Math.PI + Math.PI) % Math.PI - Math.PI / 2; rot = rr * (1 - kg); w = mix(3.8, 10.2 * gs, kg); h = mix(2.8, 7.4 * gs, kg); lit = bump(t - b.go - 0.8, 0.18) * 0.9;
          if (side) { const sweep = (b.id % 60) / 60 + Math.floor(b.id / 60) / 90; lit = Math.max(lit, Math.exp(-(((t - T.solo - 1.2) / 0.9 - sweep) ** 2) / 0.006)); } }
        if (fold2 > 0) { const d = (b.id * 7919) % 3000, rr = Math.sqrt(d / 3000), e = [960 + Math.cos(d * GA) * rr * 82, 455 + Math.sin(d * GA) * rr * 82], kk = seg(t, T.fold + 0.28 * hash(b.id, 95), T.fold + 1.35); p = arc(p, e, kk, 0.28); const shrink = seg(t, T.fold + 1.2, T.fold + 2); p = [mix(p[0], 960, shrink), mix(p[1], 455, shrink)]; w = mix(w, 2.4, kk); h = mix(h, 2, kk); rot += kk * 2; a *= 1 - inn(shrink); lit = Math.max(lit, kk * 0.4); }
        if (a > 0.01) { if (lit > 0.01 || a < 1 || rot) tile(p[0], p[1], w, h, rot, a, clamp(lit)); else { g.fillStyle = TAN; g.fillRect(p[0] - w / 2, p[1] - h / 2, w, h); } }
      }
      const na = seg(t, T.audit + 0.5, T.audit + 1.1, ios) * (1 - (side ? seg(t, T.solo - 0.5, T.solo - 0.1, ios) : dim)); if (na > 0.01) words(comma(landed), cx, 810, 112, na, 0, side ? BRASS : CHALK);
    }
  }

  function ending(t) {
    const born = seg(t, T.fold + 0.9, T.fold + 1.9), r = 96 * back(born, 1.2), y0 = 455, x0 = 960; if (born <= 0) return;
    const spread = Math.sin(Math.PI * seg(t, T.fold + 1.7, T.fold + 3.3, ios)), cells = [{ x: x0, y: y0, r }], necks = [];
    if (spread > 0.001) for (let i = 0; i < 4; i++) { const a = Math.PI * (0.25 + i / 2) + (1 - spread) * 0.9, c = { x: x0 + Math.cos(a) * 225 * spread, y: y0 + Math.sin(a) * 225 * spread, r: r * mix(0.9, 0.55, spread) }; cells.push(c); necks.push({ a: cells[0], b: c, k: 1.3 * (1 - Math.hypot(c.x - x0, c.y - y0) / 215) }); }
    for (const c of cells) glow(c.x, c.y, c.r * 2.5, BLUE, 0.3); membranes(cells, necks, BLUE, 6);
    for (const c of cells.slice(1)) disc(c.x, c.y, 11 * spread, ICE);
    const breathe = 1 + 0.03 * Math.sin((t - T.fold) * 2.4); glow(x0, y0, 130 * breathe, BRASS, 0.5 * born); diamond(x0, y0, 34 * back((t - T.fold - 1.3) / 0.7) * breathe, io((t - T.fold - 1.3) / 1.2) * Math.PI);
    say(t, "Elastic Objects", T.fold + 2.75, 99, 960, 735, 92);
    const a = ios((t - T.fold - 3.5) / 0.7); if (a > 0) { g.globalAlpha = a; g.fillStyle = "#8f99ae"; g.font = '400 30px system-ui,-apple-system,"Helvetica Neue",sans-serif'; g.textAlign = "center"; g.fillText("Final sale: one real local run. Distance and capacity modelled. The rest illustrated.", 960, 960); g.globalAlpha = 1; }
  }

  function render(t) {
    t = clamp(t, 0, DURATION);
    g.setTransform(1, 0, 0, 1, 0, 0); g.globalAlpha = 1; g.globalCompositeOperation = "source-over"; g.drawImage(bgImage, 0, 0);
    if (t < T.split - 0.4) worldScene(t);
    else { ending(t); if (t < T.fold + 2.2) realScene(t); }
    say(t, "Durable Object", 2.6, 5.4, 960, 905);
    say(t, "Elastic Object", 22.3, 25.6, 1180, 905);
    say(t, "Read", 28.6, 31.6, 960, 540, 104);
    say(t, "Merge", 32.6, 35.2, 960, 540, 104);
    say(t, "One leader", 41.9, 44.6, 1390, 740);
    say(t, "Borrow", 58.6, 61.2, 1430, 640, 96);
    say(t, "Same crowd", 64.4, 67.4, 960, 925, 80);
    say(t, "None sold twice", T.solo + 0.6, T.fold + 0.1, 960, 935, 84);
    const f = seg(t, DURATION - 0.7, DURATION, ios); if (f > 0) { g.globalAlpha = f * 0; g.fillStyle = BG; g.fillRect(0, 0, W, H); g.globalAlpha = 1; }
  }
  return { render, duration: DURATION };
}
