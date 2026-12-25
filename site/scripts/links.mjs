// Every internal link and anchor in dist/, and every repository path that a link to GitHub names. Run it after a build.
import fs from "node:fs";
import path from "node:path";
import { pages } from "./pages.mjs";

const BASE = "/elastic-objects/";
const html = Object.fromEntries(pages.map((p) => [p, fs.readFileSync(path.join("dist", p, "index.html"), "utf8")]));
let bad = 0;
let n = 0;
const complain = (p, href, why) => { bad++; console.log(`${p || "/"}: ${href} (${why})`); };
for (const [p, text] of Object.entries(html)) {
  for (const [, href] of text.matchAll(/<a\s[^>]*?href="([^"]+)"/g)) {
    n++;
    const repo = href.match(/^https:\/\/github\.com\/nebler\/elastic-objects\/blob\/main\/(.+)$/);
    if (repo && !fs.existsSync(path.join("..", repo[1]))) complain(p, href, "no such file in the repository");
    if (/^(https?|mailto):/.test(href)) continue;
    const u = new URL(href, `http://x${BASE}${p}`);
    const target = u.pathname.slice(BASE.length);
    if (!u.pathname.startsWith(BASE) || !(target in html)) { complain(p, href, "no such page"); continue; }
    if (u.hash && !html[target].includes(`id="${decodeURIComponent(u.hash.slice(1))}"`)) complain(p, href, "no such anchor");
  }
}
console.log(`${n} links checked, ${bad} broken`);
process.exit(bad ? 1 : 0);
