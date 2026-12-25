// Screenshot pages of a running `astro preview` with system Chrome, at desktop and phone width.
// Fails on console errors and warnings, and on anything that sticks out of the page.
// Usage: node scripts/screenshots.mjs [baseUrl] [page ...]
import { chromium } from "playwright-core";
import fs from "node:fs";
import { pages as all } from "./pages.mjs";

const base = process.argv[2] ?? "http://localhost:4321/elastic-objects";
const pages = process.argv.length > 3 ? process.argv.slice(3) : all;
const modes = [
  { tag: "", width: 1440, height: 900 },
  { tag: "-phone", width: 390, height: 844, isMobile: true, hasTouch: true },
];
fs.mkdirSync("screenshots", { recursive: true });
const browser = await chromium.launch({ channel: "chrome", headless: true });
let errors = 0;
for (const { tag, width, height, ...device } of modes) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, ...device });
  const page = await ctx.newPage();
  let errs = [];
  page.on("console", (m) => { if (["error", "warning"].includes(m.type())) errs.push(m.text()); });
  page.on("pageerror", (e) => errs.push(String(e)));
  for (const p of pages) {
    errs = [];
    const res = await page.goto(`${base}/${p}`, { waitUntil: "networkidle" });
    // Scroll through, so that everything that waits to be seen has been seen.
    const h = await page.evaluate(() => document.body.scrollHeight);
    for (let y = 0; y < h; y += 600) {
      await page.evaluate((yy) => window.scrollTo(0, yy), y);
      await page.waitForTimeout(140);
    }
    const wide = await page.evaluate(() => {
      const out = [];
      for (const e of document.querySelectorAll("body *")) {
        const r = e.getBoundingClientRect();
        if (r.width === 0 || r.right <= innerWidth + 1) continue;
        if (e.closest("svg") && e.tagName !== "svg") continue;
        let q = e.parentElement;
        while (q && !/(auto|scroll|hidden)/.test(getComputedStyle(q).overflowX)) q = q.parentElement;
        if (!q) out.push(`${e.tagName}.${e.className?.baseVal ?? e.className}`.slice(0, 60));
      }
      return out;
    });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(600);
    const name = (p.replace(/\/$/, "").replace(/\//g, "_") || "index") + tag;
    await page.screenshot({ path: `screenshots/${name}.png`, fullPage: true });
    const notes = [wide.length ? `TOO WIDE: ${wide.slice(0, 4).join(", ")}` : "", errs.length ? `ERRORS: ${errs.join(" | ").slice(0, 500)}` : ""].filter(Boolean);
    console.log(`${res?.status()} ${p || "/"}${tag} ${notes.join("  ")}`);
    errors += errs.length + wide.length;
  }
  await ctx.close();
}
await browser.close();
process.exit(errors ? 1 : 0);
