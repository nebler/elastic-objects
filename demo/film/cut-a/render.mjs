// node render.mjs                 film.mp4, film.webm, poster.jpg, contact-sheet.jpg
// node render.mjs sheet OUT [step] [from] [to]   review sheet, a frame every `step` seconds
// Frames are drawn one at a time in headless Chrome, so machine load cannot drop any.
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { DURATION, FPS } from "./film.js";

const here = fileURLToPath(new URL(".", import.meta.url));
const [mode = "film", outArg, step = 2, from = 0, to = DURATION] = process.argv.slice(2);
const types = { ".html": "text/html", ".js": "text/javascript", ".json": "application/json" };
const server = createServer((q, s) => { try { const p = new URL(q.url, "http://x").pathname; const f = readFileSync(join(here, p === "/" ? "index.html" : p.replaceAll("..", ""))); s.writeHead(200, { "content-type": types[extname(p)] ?? "text/html" }).end(f); } catch { s.writeHead(404).end(); } });
await new Promise((r, no) => server.once("error", no).listen(Number(process.env.PORT ?? 8841), "127.0.0.1", r));
const url = `http://127.0.0.1:${server.address().port}/#render`;
const browser = await chromium.launch({ channel: "chrome", headless: true });
const open = async () => { const p = await browser.newPage(); p.on("pageerror", (e) => console.error("page:", e.message)); await p.goto(url); await p.waitForFunction("window.ready", null, { timeout: 60000 }); return p; };
const tmp = mkdtempSync(join(tmpdir(), "film-a-"));
const ff = (...a) => { const r = spawnSync("ffmpeg", ["-y", "-v", "error", ...a], { encoding: "utf8" }); if (r.status) throw new Error(r.stderr); };
const still = async (p, t, file) => writeFileSync(file, Buffer.from(await p.evaluate((t) => window.frame(t), t), "base64"));
try {
  if (mode === "sheet") {
    const p = await open(); let n = 0; for (let t = +from; t <= +to + 1e-6; t += +step) await still(p, t, join(tmp, `${String(n++).padStart(4, "0")}.jpg`));
    ff("-i", join(tmp, "%04d.jpg"), "-vf", `scale=${process.env.WIDTH ?? 640}:-1,tile=${process.env.COLS ?? 4}x${Math.ceil(n / (process.env.COLS ?? 4))}:padding=6:color=0x445566`, "-frames:v", "1", outArg);
  } else {
    const total = Math.round(DURATION * FPS), N = Number(process.env.WORKERS ?? 4), pages = await Promise.all(Array.from({ length: N }, open));
    const master = join(tmp, "master.mp4");
    const enc = spawn("ffmpeg", ["-y", "-v", "error", "-f", "image2pipe", "-c:v", "mjpeg", "-framerate", String(FPS), "-i", "-", "-vf", "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p", "-c:v", "libx264", "-preset", "veryfast", "-crf", "8", master], { stdio: ["pipe", "inherit", "inherit"] });
    const done = new Promise((r) => enc.on("exit", r)); const t0 = Date.now();
    for (let f = 0; f < total; f += N * 4) {
      const jobs = pages.map((p, w) => p.evaluate(async (ts) => { const o = []; for (const t of ts) o.push(await window.frame(t)); return o; }, Array.from({ length: 4 }, (_, k) => f + k * N + w).filter((x) => x < total).map((x) => x / FPS)));
      const got = await Promise.all(jobs); for (let k = 0; k < 4; k++) for (let w = 0; w < N; w++) if (got[w][k]) if (!enc.stdin.write(Buffer.from(got[w][k], "base64"))) await new Promise((r) => enc.stdin.once("drain", r));
      if (f % 480 === 0) console.log(`${f}/${total} frames, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
    }
    enc.stdin.end(); await done;
    const bt = ["-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-an"], out = process.env.OUTDIR ?? here;
    const rate = process.env.KBPS ?? "690";
    for (const pass of ["1", "2"]) ff("-i", master, "-c:v", "libx264", "-preset", "slow", "-profile:v", "high", "-b:v", `${rate}k`, "-maxrate", "4000k", "-bufsize", "8000k", "-pass", pass, "-passlogfile", join(tmp, "x264"), ...bt, "-movflags", "+faststart", ...(pass === "1" ? ["-f", "null", "/dev/null"] : [join(out, "film.mp4")]));
    if (!process.env.DRAFT) ff("-i", master, "-c:v", "libvpx-vp9", "-b:v", "0", "-crf", "37", "-row-mt", "1", "-cpu-used", "3", "-threads", "8", ...bt, join(out, "film.webm"));
    const p = pages[0]; await still(p, 23.4, join(out, "poster.jpg"));
    for (const [i, t] of [15.6, 20.55, 36.1, 59.9, 72.5, 79.9].entries()) await still(p, t, join(tmp, `c${i}.jpg`));
    ff("-i", join(tmp, "c%d.jpg"), "-vf", "scale=960:-1,tile=3x2:padding=8:color=0x0a0e17", "-frames:v", "1", "-q:v", "3", join(out, "contact-sheet.jpg"));
  }
} finally { await browser.close(); server.close(); rmSync(tmp, { recursive: true, force: true }); }
