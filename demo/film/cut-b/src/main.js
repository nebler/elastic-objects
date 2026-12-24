import land from "../data/land.json";
import trace from "trace-data";
import { createStage, W, H } from "./gfx.js";
import { createFilm, DURATION, FPS, WORDS, CARD } from "./film.js";
import { ss, clamp, outCubic, lerp } from "./math.js";

const out = document.querySelector("#film"), gl = document.createElement("canvas"); gl.width = W; gl.height = H; out.width = W; out.height = H;
const cx = out.getContext("2d", { alpha: false });
const draw = createFilm(createStage(gl, land), trace);
const SERIF = `"Iowan Old Style", Palatino, "Palatino Linotype", Georgia, serif`;

function word([text, a, b, x, y, size], t, color = "#f1f3f7", track = 0.02) {
  if (t < a || t > b) return; cx.font = `${size}px ${SERIF}`; cx.textAlign = "left"; cx.textBaseline = "alphabetic"; cx.fillStyle = color;
  const gap = size * track, ws = [...text].map((c) => cx.measureText(c).width + gap), total = ws.reduce((s, w) => s + w, -gap); let px = x * W - total / 2;
  const off = ss(b - 0.7, b, t), stag = Math.min(0.045, 0.6 / text.length);
  [...text].forEach((c, i) => { const k = clamp((t - a - i * stag) / 0.75), e = outCubic(k); cx.globalAlpha = e * (1 - off); cx.shadowColor = "rgba(5,9,18,.85)"; cx.shadowBlur = size * 0.4; cx.fillText(c, px, y * H + (1 - e) * size * 0.3 - off * size * 0.12); px += ws[i]; });
  cx.globalAlpha = 1; cx.shadowBlur = 0;
}
/** Digits in fixed cells, so a running number does not wobble. */
function number(n, x, y, size, a, color) {
  if (a <= 0.003) return; cx.font = `${size}px ${SERIF}`; cx.fontVariantNumeric = "lining-nums"; cx.textBaseline = "alphabetic"; cx.textAlign = "center"; cx.globalAlpha = a; cx.fillStyle = color; cx.shadowColor = "rgba(5,9,18,.85)"; cx.shadowBlur = size * 0.35;
  const s = n.toLocaleString("en-US"), dw = cx.measureText("0").width * 1.02, cw = cx.measureText(",").width, w = [...s].map((c) => (c === "," ? cw : dw)), tot = w.reduce((p, q) => p + q, 0); let px = x - tot / 2; [...s].forEach((c, i) => { cx.fillText(c, px + w[i] / 2, y); px += w[i]; }); cx.globalAlpha = 1; cx.shadowBlur = 0;
}
export function render(t) {
  const { counters: c } = draw(t); cx.drawImage(gl, 0, 0);
  for (const w of WORDS) word(w, t);
  word(CARD, t, "#8f99ad", 0.01);
  if (t > 69) { number(c.plain, W / 2 - 448, 1010, 96, c.plainA, "#c9b39d"); number(c.elastic, lerp(W / 2 + 448, W / 2, c.move), lerp(1010, 936, c.move), lerp(96, 92, c.move), c.elasticA, "#f3cc83"); }
  if (t > DURATION - 0.0) { cx.fillStyle = "#000"; }
}
window.film = { render, DURATION, FPS, W, H, grab: (t, q = 0.96) => { render(t); return out.toDataURL("image/jpeg", q).slice(23); } };
await document.fonts.ready; render(Number(new URLSearchParams(location.search).get("t") ?? 0)); window.ready = true;

const bar = document.querySelector("#scrub"); if (bar) {
  const lab = document.querySelector("#time"), btn = document.querySelector("#play"); let t = 0, on = false, last = 0; bar.max = DURATION; const show = () => { render(t); bar.value = t; lab.textContent = `${t.toFixed(2)} s`; };
  bar.oninput = () => { t = +bar.value; show(); }; btn.onclick = () => { on = !on; btn.textContent = on ? "Pause" : "Play"; last = performance.now(); if (on) requestAnimationFrame(tick); };
  const tick = (n) => { if (!on) return; t = (t + (n - last) / 1000) % DURATION; last = n; show(); requestAnimationFrame(tick); };
  addEventListener("keydown", (e) => { if (e.key === " ") { e.preventDefault(); btn.click(); } const d = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (d) { e.preventDefault(); t = Math.min(DURATION, Math.max(0, t + d * (e.shiftKey ? 1 : 1 / FPS))); show(); } });
}
