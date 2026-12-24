// The sale: two planets, one crowd, driven by data/trace.json (a recorded run).
import { clamp, lerp, mix3, ss, outCubic, inOut, outBack, win, rng, curve, mul, add, ang, slerp, arc, norm } from "./math.js";
import { R, RID, RP, person } from "./geo.js";
import { S } from "./gfx.js";
const TAU = Math.PI * 2, ALT = 0.1, N = 3000, ROWS = 12, COLS = N / ROWS, GX = 75, GY = 40;
export const T0 = 68.9, T1 = 78.3, FOLD = 84.4;

export function makeSale(tr) {
  const s = tr.samples, end = tr.soldAt;
  const time = curve([[T0, 2.5], [70.2, 6.5], [77.6, end - 2.2], [T1, end]]); // film time → seconds of the run
  const at = (tt) => { let lo = 0, hi = s.length - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (s[m].t <= tt) lo = m; else hi = m; } return [s[lo], s[hi], clamp((tt - s[lo].t) / (s[hi].t - s[lo].t || 1))]; };
  const val = (f, tt) => { const [a, b, k] = at(tt); return lerp(f(a), f(b), k); };
  const filmAt = (tt) => { let a = T0, b = T1; for (let i = 0; i < 30; i++) { const m = (a + b) / 2; if (time(m) < tt) a = m; else b = m; } return (a + b) / 2; };
  const W = (r, tt) => val((x) => x.weights?.[r] ?? 0.2, tt);
  const rnd = rng(2024);
  const pick = (tt) => { let x = rnd() * R.reduce((q, _, i) => q + W(names[i], tt), 0); for (let i = 0; i < 5; i++) { x -= W(names[i], tt); if (x <= 0) return i; } return 4; };
  const names = ["us-west", "us-east", "eu", "asia", "sa"];
  /* when each ticket was sold, from the sold counters */
  const flights = [[], []];
  [["elastic", 0], ["plain", 1]].forEach(([m, g]) => { let i = 0; const f0 = (x) => x[m].sold; for (let j = 1; j < s.length && s[j - 1].t < end; j++) { const a = f0(s[j - 1]), b = f0(s[j]); while (i < b && i < N) { const tt = Math.min(end, lerp(s[j - 1].t, s[j].t, b > a ? (i - a + 1) / (b - a) : 1)); const f = filmAt(tt); flights[g].push({ i, at: f, r: g ? 1 : pick(tt), d: 0.75 + 0.25 * rnd(), s: rnd() }); i++; } } });
  /* the same people ask both sides; the shares of answered and refused are the recorded ones */
  const reqs = []; { let t = T0 - 0.6; while (t < T1 - 0.1) { const tt = time(t); t += -Math.log(1 - rnd()) / Math.max(2, 0.52 * val((x) => x.plain.client.sent, tt)); const r = pick(time(t)), a = person(r, rnd), x = rnd(); const ok = (m) => { const c = (f) => val((q) => q[m].client[f], time(Math.min(T1, t + 0.5))); const n = c("ok") + c("err"); return n ? x < c("ok") / n : true; };
      const base = { a, r, s: rnd(), lift: 0.22 + 0.2 * rnd(), t0: t, big: 1.5 }; const d = (to, k) => k * (0.4 + 0.36 * ang(a, RP[to]));
      const mk = (to, o) => { const d1 = d(to, 1), d2 = d(to, 0.7); return { ...base, to, ok: o, d1, d2, ta: t + d1, end: t + d1 + (o ? d2 + 0.7 : 1.5) }; }; reqs.push([mk(r, ok("elastic")), mk(1, ok("plain"))]); } }
  const evs = tr.events.filter((e) => e.t > 2.5 && e.t < end); const lead = []; { let cur = RID[s[0].elastic.leader]; lead.push({ f: -1, r: cur }); for (const x of s) { const r = RID[x.elastic.leader]; if (r !== cur && x.t < end) { lead.push({ f: filmAt(x.t), r }); cur = r; } } }
  let last = -9; const borrows = evs.filter((e) => e.kind === "borrow").map((e) => ({ f: filmAt(e.t), r: RID[e.region] })).filter((e) => { if (e.f - last < 0.05) return false; last = e.f; return true; });
  const leaderAt = (t) => { let i = 0; while (i < lead.length - 1 && lead[i + 1].f <= t) i++; const c = lead[i], p = lead[i - 1]; const k = p ? inOut((t - c.f) / 0.55) : 1; return { u: k < 1 ? slerp(RP[p.r], RP[c.r], k) : RP[c.r], k, r: c.r, p: p?.r }; };
  const count = (g, t) => { const f = flights[g]; let lo = 0, hi = f.length; while (lo < hi) { const m = (lo + hi) >> 1; if (f[m].at <= t) lo = m + 1; else hi = m; } return lo; };

  const ringSlot = (i) => { const c = Math.floor(i / ROWS), q = i % ROWS, a = (c / COLS) * TAU, r = 1.17 + q * 0.0315; return [Math.sin(a) * r, Math.cos(a) * r]; };
  const gridSlot = (i) => { const c = Math.floor(i / GY), q = i % GY; return [(c - (GX - 1) / 2) * 0.071, ((GY - 1) / 2 - q) * 0.071 + 0.27]; };
  const jit = Array.from({ length: N }, () => rnd());

  return {
    counters(t) { const a = win(69.4, 80.0, t, 0.8, 0.8); return { a, plain: flights[1].filter((x) => x.at + x.d <= t).length, elastic: Math.min(N, count(0, t - 0.5) + (t > T1 + 0.9 ? N : 0)), plainA: win(69.4, 80.3, t, 0.8, 0.8), elasticA: ss(69.4, 70.2, t) * (1 - ss(84.0, 84.8, t)), move: ss(79.4, 81.6, t) }; },
    draw(t, k) {
      const { cb, centers, P, D, lines, people, orb, request, trail, ripple, column, crown, thread, fade, C, part } = k; const { right, up, fwd } = cb; const tt = time(clamp(t, T0, T1));
      const live = ss(67.2, 69, t), quiet = 1 - ss(T1, T1 + 1.2, t);
      const place = (c, x, y, z = 0) => [c[0] + right[0] * x + up[0] * y + fwd[0] * z, c[1] + right[1] * x + up[1] * y + fwd[1] * z, c[2] + right[2] * x + up[2] * y + fwd[2] * z];
      const world = (g, i) => { const [x, y] = ringSlot(i); return place(centers[g], x, y * 0.985, -y * 0.17); };
      const origin = [0, 0, 0];
      /* planets and their crowds: same people, same moment */
      for (const g of [0, 1]) { const f = fade[g] * live; if (f <= 0.003) continue; people(g, t, (r) => clamp(W(names[r], tt) * 3.2 * quiet), f * 1.25); for (const r of reqs) { const x = r[g]; if (x.t0 > t) break; if (x.end > t) request(g, x, t, (to) => RP[to], f); } }
      /* one object */
      { const f = fade[1] * live; let no = 0, ok = 0; for (const r of reqs) { const x = r[1]; if (x.t0 > t) break; const d = t - x.ta; if (d > 0 && d < 1) x.ok ? (ok += Math.exp(-d * 7)) : (no += Math.exp(-d * 5)); } const st = clamp(no / 9) * quiet; if (f > 0.003) orb(1, add(RP[1], [Math.sin(t * 61) * 0.004 * st, Math.sin(t * 53) * 0.004 * st, 0]), { s: 1.25 * (1 - 0.18 * st) * (1 + 0.08 * Math.min(1, ok)), col: mix3(C.blue, [0.85, 0.22, 0.17], 0.95 * st), core: 1 - 0.9 * st, a: f }); }
      /* the elastic object: copies, leader and loans as recorded */
      { const f = fade[0] * live; if (f > 0.003) {
        const L = leaderAt(t); for (const b of borrows) { const x = (t - b.f) / 0.6; if (x <= 0 || x >= 1) continue; const l = leaderAt(b.f).r; if (l === b.r) continue; const F = (z) => arc(RP[l], RP[b.r], z, ALT, ALT, 0.24), z = inOut(x); trail(0, F, Math.max(0, z - 0.25), z, 9, 0.009, C.gold, 0.7 * f); D(P(F(z)), 0.02, C.gold, f, S.ticket, 0, x * 2, 2); }
        for (let r = 0; r < 5; r++) { const n = val((x) => x.elastic.copies[names[r]] ?? 0, tt); const m = Math.ceil(n - 0.01); for (let j = 0; j < m; j++) { const a = clamp(n - j); const th = j * 2.4 + t * 0.3, q = j === 0 ? 0 : 0.085 + 0.012 * j; const e = norm([Math.cos(th), Math.sin(th), 0]); const u = norm(add(RP[r], e, q)); orb(0, u, { s: (j ? 0.62 : 1.15) * outBack(a, 1.2), a: f * a, col: L.r === r && j === 0 ? mix3(C.blue, C.gold, 0.1) : C.blue }); } }
        const h = L.k < 1 ? Math.sin(Math.PI * L.k) * 0.18 : 0; column(0, L.u, 0.5 * (L.k < 1 ? 0.15 + 0.85 * Math.abs(1 - 2 * L.k) ** 2 : 1), f, t, 0.018); crown(0, L.u, ALT + 0.09 + h, t, f, 1.5);
        if (L.k < 1) trail(0, (z) => mul(slerp(RP[L.p], RP[lead[lead.findLastIndex((q) => q.f <= t)].r], z), 1 + ALT + 0.09 + Math.sin(Math.PI * z) * 0.18), Math.max(0, L.k - 0.5), L.k, 14, 0.02, C.gold, 0.9 * f);
      } }
      /* seats */
      const appear = (i) => ss(0, 1, (t - 67.9 - (i / N) * 1.1) / 0.7);
      const un = (i) => { const c = i / N; return inOut((t - 79.35 - c * 0.75 - jit[i] * 0.12) / 1.65); };
      const foldK = (i) => { const [x, y] = gridSlot(i); return inOut((t - FOLD - (1 - Math.hypot(x, y) / 3.2) * 0.35 - jit[i] * 0.18) / 1.0); };
      const goal = place(origin, 0, 0.27);
      for (const g of [1, 0]) {
        const f = g ? fade[1] : 1, fl = flights[g]; if (f <= 0.003) continue;
        for (let i = 0; i < N; i++) {
          const x = fl[i]; const got = x && t >= x.at + x.d; let p = world(g, i);
          if (!got || g) { const e = appear(i) * f * (g ? 1 : 1 - ss(79, 80, t)); if (!got) D(p, 0.0062, C.brown, 0.42 * e, S.dot); }
          if (!x || t < x.at) continue;
          let a = f, sz = 0.0125, glow = 0;
          if (!got) { const z = (t - x.at) / x.d, e = inOut(z); const o = mul(RP[x.r], 1 + ALT); const A = P(o, g); const mid = add(centers[g], add([A[0] - centers[g][0], A[1] - centers[g][1], A[2] - centers[g][2]], fwd, -0.25), 1.28); const q1 = mix3(A, mid, e), q2 = mix3(mid, p, e); p = mix3(q1, q2, e); a *= clamp(z * 6); sz = 0.0165 * lerp(1, 0.78, e); glow = 0.3; }
          else { const n = t - x.at - x.d; const fr = Math.exp(-n * 5); sz *= 1 + 0.9 * fr; glow = 0.4 * fr; }
          if (!g && t > 79.3) {
            const e = un(i); const [gx, gy] = gridSlot(i); const th = 0.2 * Math.sin((t - 82.2) * 0.75), bow = 0.05 * gx * gx; const q = place(origin, gx * Math.cos(th), gy, gx * Math.sin(th) - bow - 1.35 * Math.sin(Math.PI * e)); p = mix3(p, q, e); sz = lerp(sz, 0.0215, e);
            const sweep = Math.exp(-(((gx + gy * 0.35 - lerp(-3.9, 4.1, clamp((t - 82.0) / 1.7))) / 0.24) ** 2)); if (t > 82 && t < 83.8) { sz *= 1 + 0.35 * sweep; glow = Math.max(glow, 0.5 * sweep); }
            const fo = foldK(i); if (fo > 0) { const an = fo * 2.2, dx = p[0] - goal[0]; const rx = gx, ry = gy - 0.27, m = 1 - fo; p = place(origin, (rx * Math.cos(an) - ry * Math.sin(an)) * m, 0.27 + (rx * Math.sin(an) + ry * Math.cos(an)) * m); sz *= lerp(1, 0.45, fo); a *= 1 - ss(0.9, 1, fo); }
          }
          const w = clamp(glow * 1.6); D(p, sz, w ? mix3(C.gold, C.white, w) : C.gold, a * 0.95, S.ticket, 0, 0, 1); if (glow > 0.03) D(p, sz * 2.6, C.gold, glow * a, S.glow);
        }
      }
      /* sold out: the ring closes */
      const cl = t - T1 - 0.75; if (cl > 0 && cl < 1.2) D(centers[0], 1.17 + 0.6 * outCubic(cl / 1.2), C.gold, 0.55 * (1 - cl / 1.2) ** 2, S.ring, 0.012);
      /* everything is one object again */
      const o = ss(FOLD + 0.7, FOLD + 1.5, t); if (o > 0) { const b = outBack((t - FOLD - 0.75) / 1.1, 1.3), br = 1 + 0.025 * Math.sin((t - FOLD) * 2.1); D(goal, 1.25 * br, C.blue, 0.2 * o, S.glow); D(goal, 0.62 * Math.max(0, b) * br, C.blue, o, S.orb, 1); const rk = (t - FOLD - 1.2) / 1.6; if (rk > 0 && rk < 1) D(goal, 0.35 + 1.7 * outCubic(rk), C.blue, 0.4 * (1 - rk) ** 2, S.ring, 0.012); }
    },
  };
}
