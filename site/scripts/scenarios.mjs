// Play the live figures to the end and check what they claim. They run the real runtime, so this is also a test of the port.
// Usage: node scripts/scenarios.mjs [baseUrl]   → screenshots/scenarios/*.png
import { chromium } from "playwright-core";
import fs from "node:fs";

const base = process.argv[2] ?? "http://localhost:4321/elastic-objects";
fs.mkdirSync("screenshots/scenarios", { recursive: true });
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({ viewport: { width: 1200, height: 1000 } });
const errs = [];
page.on("console", (m) => { if (["error", "warning"].includes(m.type())) errs.push(m.text()); });
page.on("pageerror", (e) => errs.push(String(e)));
let failed = 0;
const text = (sel, o) => page.textContent(`${sel} [data-o="${o}"]`);
const check = (what, ok, seen) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}: ${String(seen).replace(/\s+/g, " ").slice(0, 230)}`); if (!ok) failed++; };
const shot = (sel, name) => page.locator(sel).locator("xpath=ancestor::figure").screenshot({ path: `screenshots/scenarios/${name}.png` });
const open = async (p, sel) => { await page.goto(`${base}/docs/${p}/`, { waitUntil: "networkidle" }); await page.locator(sel).scrollIntoViewIfNeeded(); await page.waitForTimeout(1200); };

await open("fields", "[data-compact]");
await page.uncheck("[data-fix]"); await page.click('[data-act="compact"]'); await page.click('[data-act="late"]');
check("a late report joined after a compaction counts twice", /counted twice/i.test(await text("[data-compact]", "say")), await text("[data-compact]", "truth"));
await shot("[data-compact]", "compaction");
await page.click('[data-j="wrong"]'); await page.waitForTimeout(2500);
check("the wrong join breaks idempotence", /broken/.test(await page.textContent('[data-law="idempotent"] [data-o="res"]')), await page.textContent('[data-law="idempotent"] [data-o="res"]'));

await open("leader-and-migration", "[data-close]");
await page.click('[data-do="closeNow"]'); await page.waitForTimeout(400);
check("a plain close misses votes", /were not counted/.test(await text("[data-close]", "say")), await text("[data-close]", "say"));
await page.click('[data-do="closeExact"]'); await page.waitForTimeout(3500);
check("an exact close counts them", /Every vote acknowledged/.test(await text("[data-close]", "say")), await text("[data-close]", "say"));

await open("quantities", "[data-qsim]");
await page.click('[data-qsim] [data-speed="1"]'); await page.waitForTimeout(4000);
await page.click("[data-qsim] [data-audit]"); await page.waitForTimeout(1500);
check("the audit balances", /Consistent/.test(await text("[data-qsim]", "say")), await text("[data-qsim]", "say"));
await page.waitForTimeout(7000);
check("sold out, none twice", (await text("[data-qsim]", "sold")) === "400" && (await text("[data-qsim]", "dup")) === "0", `${await text("[data-qsim]", "sold")} sold, ${await text("[data-qsim]", "dup")} twice`);
await shot("[data-qsim]", "quantity");

await open("retries", "[data-keylab]");
for (const [k, n] of [["none", 2], ["first", 1], ["fine", 1], ["retry", 1], ["other", 1]]) {
  await page.click(`[data-case="${k}"]`); await page.waitForTimeout(5200);
  check(`retry lab, ${k}`, (await text("[data-keylab]", "sold")) === String(n), `${await text("[data-keylab]", "sold")} sold. ${await text("[data-keylab]", "answers")}`);
  await shot("[data-keylab]", `keys-${k}`);
}

await open("durability", "[data-crash]");
for (const k of ["leader", "eu", "all"]) { await page.click(`[data-kill="${k}"]`); await page.waitForTimeout(1500); }
await page.click("[data-count]"); await page.waitForTimeout(2500);
check("nothing acknowledged is lost in crashes", (await text("[data-crash]", "miss")) === "0", await page.textContent("[data-crash] > .say"));
await shot("[data-crash]", "crash");
await page.uncheck("[data-durable]"); await page.waitForTimeout(1500); await page.click('[data-kill="leader"]'); await page.waitForTimeout(1200);
await page.click("[data-count]"); await page.waitForTimeout(3500);
check("without a disk it is", Number(await text("[data-crash]", "miss")) > 0, await page.textContent("[data-crash] > .say"));
for (const k of ["eu", "leader", "asia"]) { await page.click(`[data-up="${k}"]`); await page.waitForTimeout(2500); if (k === "eu") await shot("[data-deploy]", "deploy-1"); }
const gifts = await page.$$eval('[data-deploy] [data-o="gifts"]', (x) => x.map((e) => Number(e.textContent)));
check("no gift is lost in the deploy", Math.max(...gifts) - Math.min(...gifts) < 25 && gifts[0] > 20, gifts.join(" / "));
await shot("[data-deploy]", "deploy-3");
await page.locator("[data-sleep]").scrollIntoViewIfNeeded(); await page.waitForTimeout(12000);
check("the idle object sleeps", (await text("[data-sleep]", "st")) === "asleep", await text("[data-sleep]", "why"));
await shot("[data-sleep]", "sleep");

await open("where-it-stops", "[data-strand]");
await page.uncheck("[data-buyers]"); await page.click("[data-cut]"); await page.waitForTimeout(20000);
check("a cut region strands units", /stranded/.test(await text("[data-strand]", "say")), await text("[data-strand]", "say"));
await shot("[data-strand]", "stranded");
await page.click("[data-cut]"); await page.waitForTimeout(4000);
check("they sell after it is back", (await text("[data-strand]", "sold")) === "900", await text("[data-strand]", "sold"));
await page.check("[data-lease]"); await page.waitForTimeout(800); await page.click("[data-cut]"); await page.waitForTimeout(20000);
check("a lease ends the refusals", Number(await text("[data-strand]", "so")) > 0, await text("[data-strand]", "say"));
await shot("[data-strand]", "lease");

await open("agents", "[data-budget]"); await page.waitForTimeout(13500);
check("the quantity stops at the budget", (await text("[data-budget]", "qs")) === "$60.00", `${await text("[data-budget]", "qs")} against ${await text("[data-budget]", "cs")}`);
await shot("[data-budget]", "budget");
if (errs.length) console.log("ERRORS", errs.join(" | ").slice(0, 1500));
await browser.close();
process.exit(failed || errs.length ? 1 : 0);
