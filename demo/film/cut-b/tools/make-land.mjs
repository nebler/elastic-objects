// Writes data/land.json: points of a Fibonacci sphere that fall on land.
// Source: Natural Earth 1:110m land (public domain), via world-atlas (ISC).
import { readFileSync, writeFileSync } from "node:fs";
import { feature } from "topojson-client";
const topo = JSON.parse(readFileSync(new URL("../node_modules/world-atlas/land-110m.json", import.meta.url)));
const polys = feature(topo, topo.objects.land).features.flatMap((f) => (f.geometry.type === "Polygon" ? [f.geometry.coordinates] : f.geometry.coordinates));
const inRing = (x, y, r) => { let c = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) { const [xi, yi] = r[i], [xj, yj] = r[j]; if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c; } return c; };
const boxes = polys.map((p) => { const xs = p[0].map((q) => q[0]), ys = p[0].map((q) => q[1]); return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]; });
// Fiji straddles the antimeridian: drawn naively it becomes a line around the world.
for (let k = polys.length - 1; k >= 0; k--) if (boxes[k][2] - boxes[k][0] > 300 && boxes[k][3] < 0 && boxes[k][1] > -60) { polys.splice(k, 1); boxes.splice(k, 1); }
const N = 52000, out = [], G = Math.PI * (3 - Math.sqrt(5));
for (let i = 0; i < N; i++) {
  const lat = (Math.asin(1 - (2 * (i + 0.5)) / N) * 180) / Math.PI;
  const lon = ((((i * G * 180) / Math.PI) % 360) + 540) % 360 - 180;
  if (lat < -60) continue;
  if (polys.some((p, k) => { const b = boxes[k]; return lon >= b[0] && lon <= b[2] && lat >= b[1] && lat <= b[3] && inRing(lon, lat, p[0]) && !p.slice(1).some((h) => inRing(lon, lat, h)); })) out.push(Math.round(lon * 100), Math.round(lat * 100));
}
writeFileSync(new URL("../data/land.json", import.meta.url), JSON.stringify(out));
console.log(out.length / 2, "land points");
