// Use every control in every figure, and fail on console errors or a control that cannot be used.
// Usage: node scripts/interact.mjs [baseUrl] [page ...]
import { chromium } from "playwright-core";
import { pages as all } from "./pages.mjs";

const base = process.argv[2] ?? "http://localhost:4321/elastic-objects";
const pages = process.argv.length > 3 ? process.argv.slice(3) : all;
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
let total = 0;
let errs = [];
page.on("console", (m) => { if (["error", "warning"].includes(m.type())) errs.push(m.text()); });
page.on("pageerror", (e) => errs.push(String(e)));
for (const p of pages) {
  errs = [];
  await page.goto(`${base}/${p}`, { waitUntil: "networkidle" });
  let n = 0;
  // step through every stepper to its end
  for (const next of await page.$$("[data-stepper] .bar [data-next]")) {
    await next.scrollIntoViewIfNeeded();
    const steps = Number(await next.evaluate((b) => b.closest("[data-stepper]").dataset.n));
    for (let i = 0; i < steps; i++) { await next.click(); n++; }
  }
  // drag every slider to its ends and back
  for (const r of await page.$$('input[type="range"]')) {
    await r.scrollIntoViewIfNeeded();
    await r.evaluate((el) => {
      for (const v of [el.min, el.max, String((Number(el.min) + Number(el.max)) / 2)]) {
        el.value = v;
        el.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });
    n++;
    await page.waitForTimeout(150);
  }
  // press every other control once, and see whether the page survives
  const controls = "figure button:not([data-prev]):not([data-next]):not([data-goto]), figure input[type=checkbox], figure [data-note], figure [data-col]";
  for (const b of await page.$$(controls)) {
    if (!(await b.isVisible().catch(() => false)) || !(await b.isEnabled().catch(() => false))) continue;
    await b.scrollIntoViewIfNeeded().catch(() => {});
    await b.click({ timeout: 2000 }).catch((e) => { if (!/not attached|detached/.test(String(e))) errs.push(`cannot click: ${String(e).slice(0, 160)}`); });
    n++;
  }
  await page.waitForTimeout(1500);
  console.log(`${p || "/"}: ${n} interactions${errs.length ? "  ERRORS: " + errs.join(" | ").slice(0, 900) : ""}`);
  total += errs.length;
}
await browser.close();
process.exit(total ? 1 : 0);
