// Renders every frame in headless Chrome and encodes it.
//   node tools/render.mjs [--out dir] [--pages 3] [--draft]
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, rmSync, statSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import "./build.mjs";
import { open } from "./browser.mjs";
const arg = (n, d) => { const i = process.argv.indexOf(n); return i < 0 ? d : process.argv[i + 1]; };
const root = new URL("..", import.meta.url).pathname, out = arg("--out", root), draft = process.argv.includes("--draft"), nPages = +arg("--pages", 3), step = draft ? 2 : 1;
mkdirSync(out, { recursive: true }); const tmp = mkdtempSync(join(tmpdir(), "film-b-")), master = join(tmp, "master.mp4");
const { pages, close } = await open(Number(process.env.PORT ?? 8852), nPages);
const { DURATION, FPS } = await pages[0].evaluate(() => ({ DURATION: film.DURATION, FPS: film.FPS })); const N = Math.round(DURATION * FPS / step), fps = FPS / step;
const ff = spawn("ffmpeg", ["-y", "-loglevel", "error", "-f", "image2pipe", "-c:v", "mjpeg", "-framerate", String(fps), "-i", "-", "-vf", "scale=in_range=pc:in_color_matrix=bt601:out_range=tv:out_color_matrix=bt709,format=yuv420p", "-c:v", "libx264", "-preset", "veryfast", "-crf", draft ? "20" : "9", "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709", master], { stdio: ["pipe", "inherit", "inherit"] });
const t0 = Date.now(), ready = new Map(); let next = 0, write = 0;
await Promise.all(pages.map(async (p) => { while (next < N) { const i = next++; ready.set(i, Buffer.from(await p.evaluate((t) => film.grab(t, 0.97), i / fps), "base64")); while (ready.has(write)) { const b = ready.get(write); ready.delete(write++); if (!ff.stdin.write(b)) await once(ff.stdin, "drain"); if (write % 600 === 0) console.log(`${write}/${N}  ${((Date.now() - t0) / 1000).toFixed(0)} s`); } } }));
ff.stdin.end(); await once(ff, "close");
const run = (...a) => { const r = spawnSync("ffmpeg", ["-y", "-loglevel", "error", ...a], { stdio: "inherit", cwd: tmp }); if (r.status) throw new Error("ffmpeg failed"); };
if (draft) run("-i", master, "-c", "copy", join(out, "draft.mp4"));
else {
  const kbps = Math.floor((7.6 * 8 * 1000 * 1000) / 1000 / DURATION), x = ["-c:v", "libx264", "-preset", "veryslow", "-tune", "animation", "-profile:v", "high", "-b:v", `${kbps}k`, "-maxrate", "2600k", "-bufsize", "5200k", "-aq-mode", "3", "-pix_fmt", "yuv420p", "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709"];
  run("-i", master, ...x, "-pass", "1", "-f", "null", "/dev/null"); run("-i", master, ...x, "-pass", "2", "-movflags", "+faststart", join(out, "film.mp4"));
  run("-i", master, "-c:v", "libvpx-vp9", "-b:v", `${Math.floor(kbps * 0.85)}k`, "-row-mt", "1", "-tile-columns", "2", "-cpu-used", "2", "-g", "600", join(out, "film.webm"));
  for (const f of ["film.mp4", "film.webm"]) console.log(f, (statSync(join(out, f)).size / 1e6).toFixed(2), "MB");
  const still = async (t, q) => Buffer.from(await pages[0].evaluate(([t, q]) => film.grab(t, q), [t, q]), "base64");
  writeFileSync(join(out, "poster.jpg"), await still(75.2, 0.9));
  let k = 0; for (const t of [5, 16.6, 26, 47.5, 64.1, 75.2]) writeFileSync(join(tmp, `c${k++}.jpg`), await still(t, 0.95)); run("-i", "c%d.jpg", "-vf", "scale=960:-1:flags=lanczos,tile=3x2:padding=8:color=0x0f1420", "-frames:v", "1", "-q:v", "3", join(out, "contact-sheet.jpg"));
}
await close(); rmSync(tmp, { recursive: true, force: true }); console.log(`done in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
