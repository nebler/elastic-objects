// Keyboard focus, reduced motion and search. Usage: node scripts/access.mjs [baseUrl]
import { chromium } from "playwright-core";
import { pages } from "./pages.mjs";

const base = process.argv[2] ?? "http://localhost:4321/elastic-objects";
const browser = await chromium.launch({ channel: "chrome", headless: true });
let failed = 0;
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
let stops = 0;
for (const p of pages) {
  await page.goto(`${base}/${p}`, { waitUntil: "networkidle" });
  const bad = new Set();
  for (let i = 0; i < 400; i++) {
    await page.keyboard.press("Tab");
    const r = await page.evaluate(() => {
      const e = document.activeElement;
      if (!e || e === document.body) return null;
      if (e.dataset.seen) return "again";
      e.dataset.seen = "1";
      const ring = (x) => {
        const s = getComputedStyle(x);
        return (s.outlineStyle !== "none" && s.outlineWidth !== "0px") || (x.tagName === "circle" && s.stroke !== "none");
      };
      return [e, ...e.querySelectorAll("circle")].some(ring) ? "ok" : `${e.tagName} ${(e.getAttribute("aria-label") ?? e.textContent).trim().slice(0, 30)}`;
    });
    if (!r || r === "again") break;
    stops++;
    if (r !== "ok") bad.add(r);
  }
  if (bad.size) {
    failed += bad.size;
    console.log(`${p}: no visible focus on ${[...bad].slice(0, 5).join("; ")}`);
  }
}
console.log(`keyboard: ${stops} stops on ${pages.length} pages`);

for (const [q, want] of [["idempotency", "retries"], ["quantity", "quantities"], ["compaction", "fields"], ["Rivet", "beyond-cloudflare"], ["linearizable", "leader"]]) {
  await page.goto(`${base}/docs/why/`, { waitUntil: "networkidle" });
  await page.keyboard.press("/");
  await page.waitForSelector("#search input");
  await page.fill("#search input", q);
  await page.waitForSelector(".pagefind-ui__result-link");
  await page.waitForTimeout(500);
  const hits = await page.$$eval(".pagefind-ui__result-link", (x) => x.map((a) => a.getAttribute("href")));
  const ok = hits.some((h) => h.includes(want));
  if (!ok) failed++;
  console.log(`search "${q}": ${hits.length} shown${ok ? "" : `, but none from ${want}`}`);
}
await page.close();

const calm = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
const still = await calm.newPage();
const errs = [];
still.on("pageerror", (e) => errs.push(String(e)));
let n = 0;
for (const p of pages) {
  await still.goto(`${base}/${p}`, { waitUntil: "networkidle" });
  for (const f of await still.$$("figure.fig, .hero-viz")) {
    await f.scrollIntoViewIfNeeded();
    await still.waitForTimeout(900);
    const before = await f.evaluate((e) => e.innerHTML);
    await still.waitForTimeout(700);
    const after = await f.evaluate((e) => e.innerHTML);
    if (before !== after) {
      failed++;
      console.log(`${p}: moves by itself under reduced motion: ${await f.evaluate((e) => e.querySelector(".fig-title")?.textContent)}`);
    }
    n++;
  }
}
console.log(`reduced motion: ${n} figures${errs.length ? ` ERRORS ${errs.join(" | ")}` : ""}`);
await browser.close();
process.exit(failed || errs.length ? 1 : 0);
