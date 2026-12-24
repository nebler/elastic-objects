// Stills: node tools/frames.mjs <outdir> 1 2.5 10   (or from:to:step)
import { mkdirSync, writeFileSync } from "node:fs";
import "./build.mjs";
import { open } from "./browser.mjs";
const [dir, ...ts] = process.argv.slice(2); mkdirSync(dir, { recursive: true });
const times = ts.flatMap((x) => { const [a, b, s] = x.split(":").map(Number); return b === undefined ? [a] : Array.from({ length: Math.floor((b - a) / s + 1e-6) + 1 }, (_, i) => a + i * s); });
const { pages: [p], close } = await open(Number(process.env.PORT ?? 8851)); const t0 = Date.now();
for (const t of times) writeFileSync(`${dir}/${t.toFixed(2).padStart(5, "0")}.jpg`, Buffer.from(await p.evaluate((t) => film.grab(t, 0.92), t), "base64"));
console.log(times.length, "stills,", ((Date.now() - t0) / times.length).toFixed(0), "ms each"); await close();
