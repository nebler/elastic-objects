import { chromium } from "playwright-core";
import { serve } from "./serve.mjs";
export async function open(port, pages = 1) {
  const server = await serve(port);
  const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"] });
  const ps = await Promise.all(Array.from({ length: pages }, async () => { const p = await browser.newPage({ viewport: { width: 1920, height: 1080 } }); p.on("pageerror", (e) => console.error("page:", e.message)); p.on("console", (m) => ["error", "warning"].includes(m.type()) && console.error("console:", m.text().slice(0, 600))); await p.goto(`http://127.0.0.1:${port}/?render`); await p.waitForFunction("window.ready", null, { timeout: 60000 }); return p; }));
  return { pages: ps, close: async () => { await browser.close(); server.close(); } };
}
