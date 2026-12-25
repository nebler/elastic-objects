// Screenshot every figure on the given pages (for checking visualizations one by one).
// Usage: node scripts/figshots.mjs baseUrl page [page ...]   → screenshots/figs/<page>-<n>.png
// PHONE=1 uses a phone's width, STEP=k moves every stepper to step k first, REDUCED=1 asks for less motion.
import { chromium } from "playwright-core";
import fs from "node:fs";
import { pages as all } from "./pages.mjs";

const [base, ...args] = process.argv.slice(2);
const pages = args.length ? args : all;
const { PHONE, STEP, REDUCED, WAIT = "2600" } = process.env;
fs.mkdirSync("screenshots/figs", { recursive: true });
const browser = await chromium.launch({ channel: "chrome", headless: true });
const ctx = await browser.newContext({
  viewport: PHONE ? { width: 390, height: 844 } : { width: 1440, height: 900 },
  isMobile: !!PHONE,
  reducedMotion: REDUCED ? "reduce" : "no-preference",
});
const page = await ctx.newPage();
let errs = [];
page.on("console", (m) => { if (["error", "warning"].includes(m.type())) errs.push(m.text()); });
page.on("pageerror", (e) => errs.push(String(e)));
const tag = (PHONE ? "-phone" : "") + (STEP ? `-s${STEP}` : "") + (REDUCED ? "-reduced" : "");
for (const p of pages) {
  errs = [];
  await page.goto(`${base}/${p}`, { waitUntil: "networkidle" });
  const figs = await page.$$("figure.fig");
  const name = p.replace(/\/$/, "").replace(/\//g, "_") || "index";
  for (let i = 0; i < figs.length; i++) {
    await figs[i].scrollIntoViewIfNeeded();
    if (STEP) await figs[i].evaluate((f, k) => f.querySelectorAll(`[data-goto="${k}"]`).forEach((b) => b.click()), STEP);
    await page.waitForTimeout(Number(WAIT));
    await figs[i].screenshot({ path: `screenshots/figs/${name}-${i + 1}${tag}.png` });
  }
  console.log(p || "/", figs.length, "figures", errs.length ? "ERRORS " + errs.join(" | ").slice(0, 600) : "");
}
await browser.close();
