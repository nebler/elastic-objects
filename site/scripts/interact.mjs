// Smoke-test every interactive control on every page and report console errors.
// Usage: node scripts/interact.mjs [baseUrl]
import { chromium } from "playwright-core";

const base = process.argv[2] ?? "http://localhost:4321/elastic-objects";
const pages = ["", "docs/why/", "docs/from-scratch/", "docs/method-classes/", "docs/merging/", "docs/leader-and-migration/",
  "docs/escrow/", "docs/scaling/", "docs/blood/", "docs/prior-art/", "docs/demo/", "docs/limits/", "docs/api/"];
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
let total = 0;
for (const p of pages) {
  const errs = [];
  page.removeAllListeners("console");
  page.removeAllListeners("pageerror");
  page.on("console", (m) => { if (m.type() === "error") errs.push(m.text()); });
  page.on("pageerror", (e) => errs.push(String(e)));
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
  // press segmented buttons, toggles, game options and other buttons inside figures
  for (const b of await page.$$("figure .seg button, figure input[type=checkbox], figure .opt, figure [data-preset], figure [data-run], figure [data-mint], figure [data-reset], figure button.c, figure [data-note], figure [data-calm] .btn")) {
    if (!(await b.isVisible())) continue;
    await b.scrollIntoViewIfNeeded();
    await b.click({ timeout: 2000 }).catch(() => {});
    n++;
  }
  await page.waitForTimeout(1500);
  console.log(`${p || "/"}: ${n} interactions${errs.length ? "  ERRORS: " + errs.join(" | ").slice(0, 800) : ""}`);
  total += errs.length;
}
await browser.close();
process.exit(total ? 1 : 0);
