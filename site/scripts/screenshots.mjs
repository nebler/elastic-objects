// Screenshot pages of a running `astro preview` with system Chrome and report console errors.
// Usage: node scripts/screenshots.mjs [baseUrl] [page ...]
import { chromium } from "playwright-core";
import fs from "node:fs";

const base = process.argv[2] ?? "http://localhost:4321/elastic-objects";
const pages = process.argv.slice(3).length
  ? process.argv.slice(3)
  : ["", "docs/why/", "docs/from-scratch/", "docs/method-classes/", "docs/merging/", "docs/leader-and-migration/",
     "docs/escrow/", "docs/scaling/", "docs/blood/", "docs/prior-art/", "docs/demo/", "docs/limits/", "docs/api/"];
fs.mkdirSync("screenshots", { recursive: true });
const browser = await chromium.launch({ channel: "chrome", headless: true });
let errors = 0;
for (const reduced of [false, true]) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, reducedMotion: reduced ? "reduce" : "no-preference" });
  for (const p of reduced ? pages.slice(0, 3) : pages) {
    const page = await ctx.newPage();
    const errs = [];
    page.on("console", (m) => { if (m.type() === "error") errs.push(m.text()); });
    page.on("pageerror", (e) => errs.push(String(e)));
    const res = await page.goto(`${base}/${p}`, { waitUntil: "networkidle" });
    // scroll through so in-view animations trigger
    const h = await page.evaluate(() => document.body.scrollHeight);
    for (let y = 0; y < h; y += 700) { await page.evaluate((yy) => window.scrollTo(0, yy), y); await page.waitForTimeout(120); }
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(2500);
    const name = (p.replace(/\/$/, "").replace(/\//g, "_") || "index") + (reduced ? "-reduced" : "");
    await page.screenshot({ path: `screenshots/${name}.png`, fullPage: true });
    console.log(`${res?.status()} ${p || "/"}${reduced ? " (reduced motion)" : ""}${errs.length ? "  ERRORS: " + errs.join(" | ") : ""}`);
    errors += errs.length;
    await page.close();
  }
  await ctx.close();
}
await browser.close();
process.exit(errors ? 1 : 0);
