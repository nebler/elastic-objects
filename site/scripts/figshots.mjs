// Screenshot every figure on the given pages (for checking visualizations one by one).
// Usage: node scripts/figshots.mjs baseUrl page [page ...]   → screenshots/figs/<page>-<n>.png
import { chromium } from "playwright-core";
import fs from "node:fs";

const [base, ...pages] = process.argv.slice(2);
fs.mkdirSync("screenshots/figs", { recursive: true });
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errs = [];
page.on("console", (m) => { if (m.type() === "error") errs.push(m.text()); });
page.on("pageerror", (e) => errs.push(String(e)));
for (const p of pages) {
  await page.goto(`${base}/${p}`, { waitUntil: "networkidle" });
  const figs = await page.$$("figure.fig");
  const name = p.replace(/\/$/, "").replace(/\//g, "_") || "index";
  for (let i = 0; i < figs.length; i++) {
    await figs[i].scrollIntoViewIfNeeded();
    await page.waitForTimeout(2600);
    await figs[i].screenshot({ path: `screenshots/figs/${name}-${i + 1}.png` });
  }
  console.log(p, figs.length, "figures", errs.length ? "ERRORS " + errs.splice(0).join(" | ").slice(0, 600) : "");
}
await browser.close();
