/** npx tsx src/one.ts "Allowance, with refill" : the whole table of one object. */
import { derive } from "./derive.js";
import { SUBJECTS } from "./subjects.js";
import { VARIANTS } from "./variants.js";
const s = [...SUBJECTS, ...VARIANTS].find((x) => x.id === process.argv[2]);
if (!s) throw new Error(`choose from: ${[...SUBJECTS, ...VARIANTS].map((x) => x.id).join(" / ")}`);
const t = derive(s);
console.table(Object.fromEntries(Object.keys(t.labels).map((m) => [m, { "by hand": t.labels[m], derived: t.derived[m], "from the handles": t.byHandles[m], "looks at": t.looks[m]!.join(" ") }])));
for (const p of t.pairs) if (p.conflict.length) console.log(`${p.x} + ${p.y}: ${p.conflict.join(", ")}${p.needs ? `, only if one copy is ahead by ${p.needs.join(", ")}` : ""}\n`, p.witness[p.conflict[0]!]);
