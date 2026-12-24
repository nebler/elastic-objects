// Records the story: story.webm, story.mp4 and stills, in this directory.
//
//   npm run showcase            # in one terminal
//   npm run record              # in another (needs system Chrome and ffmpeg)
//
// Frames come from Chrome's own screencast with their real timestamps, so the
// video plays at the speed the story ran. Nothing is sped up or edited.
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const out = process.env.OUT ?? dirname(fileURLToPath(import.meta.url));
const URL_ = process.env.URL ?? "http://localhost:8788";
const [width, height] = (process.env.SIZE ?? "1920x1080").split("x").map(Number);
const tmp = mkdtempSync(join(tmpdir(), "elastic-rec-"));

const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({ viewport: { width, height }, screen: { width, height } });
const problems = [];
page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
page.on("pageerror", (e) => problems.push(String(e)));
await page.goto(URL_);
await page.waitForSelector(".map");
await page.waitForTimeout(1500);

const cdp = await page.context().newCDPSession(page);
// The screencast films the window, whose toolbar takes 87 px from the page: make room for it.
const { windowId } = await cdp.send("Browser.getWindowForTarget");
await cdp.send("Browser.setWindowBounds", { windowId, bounds: { width, height: height + 87 } });
const frames = []; // { file, t } with t in seconds
cdp.on("Page.screencastFrame", ({ data, metadata, sessionId }) => {
  void cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
  const t = metadata.timestamp;
  if (frames.length && t - frames.at(-1).t < 1 / 31) return; // 30 fps is plenty
  const file = join(tmp, `${String(frames.length).padStart(6, "0")}.jpg`);
  writeFileSync(file, Buffer.from(data, "base64"));
  frames.push({ file, t });
});
await cdp.send("Page.startScreencast", { format: "jpeg", quality: 92, maxWidth: width, maxHeight: height });
await page.waitForTimeout(2000);
await page.click("#play");

// Follow the captions, both for the log and to know which frames to keep as stills.
const beats = [];
const t0 = Date.now();
let last = "";
while (Date.now() - t0 < 180_000) {
  const s = await page.evaluate(() => ({
    title: document.querySelector("#cap-title").textContent,
    text: document.querySelector("#cap-text").textContent,
    done: !document.querySelector("#overlay").hidden,
  }));
  if (s.title !== last) {
    last = s.title;
    beats.push({ at: Date.now() / 1000, ...s });
  }
  Object.assign(beats.at(-1), { text: s.text });
  if (s.done || s.title === "Something went wrong") break;
  await page.waitForTimeout(100);
}
const scorecard = await page.textContent("#reveal");
await page.waitForTimeout(9000);
const end = Date.now() / 1000;
await cdp.send("Page.stopScreencast");
await browser.close();

for (const [i, b] of beats.entries()) console.log(`${(b.at - t0 / 1000).toFixed(1).padStart(6)}s  ${b.title}\n         ${b.text}`, i === beats.length - 1 ? `\n${scorecard?.replace(/\s+/g, " ")}` : "");
if (problems.length) console.log(`${problems.length} page errors, first:`, problems[0]);

const still = (name, at) => {
  const f = frames.reduce((a, x) => (Math.abs(x.t - at) < Math.abs(a.t - at) ? x : a));
  copyFileSync(f.file, join(out, `${name}.jpg`));
};
// Just before the next caption: by then the numbers have settled.
const endOf = (re) => {
  const i = beats.findLastIndex((b) => re.test(b.title));
  return i < 0 ? null : (beats[i + 1]?.at ?? end) - 0.6;
};
for (const [name, re] of [["1-crowd", /crowd arrives/], ["2-copies", /copies itself/], ["3-leader", /follows to Asia/], ["4-borrow", /borrows/], ["5-sold-out", /^Sold out$/]]) {
  const at = endOf(re);
  if (at) still(name, at);
  else console.log(`no still for ${name}: that caption never appeared`);
}
still("6-audit", end - 1);

const list = frames.map((f, i) => `file '${f.file}'\nduration ${((frames[i + 1]?.t ?? end) - f.t).toFixed(4)}`).join("\n");
writeFileSync(join(tmp, "list.txt"), `${list}\nfile '${frames.at(-1).file}'\n`);
const ff = (...args) => {
  const r = spawnSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", join(tmp, "list.txt"), "-vf", `fps=30,scale=${width}:${height},format=yuv420p`, ...args], { encoding: "utf8" });
  if (r.status !== 0) console.error(r.error ?? r.stderr);
};
ff("-c:v", "libx264", "-preset", "slow", "-crf", "23", "-movflags", "+faststart", join(out, "story.mp4"));
ff("-c:v", "libvpx-vp9", "-crf", "36", "-b:v", "0", "-row-mt", "1", "-cpu-used", "4", join(out, "story.webm"));
rmSync(tmp, { recursive: true, force: true });
console.log(`${frames.length} frames, ${(end - frames[0].t).toFixed(0)} s`);
