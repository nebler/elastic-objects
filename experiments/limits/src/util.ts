import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const dir = fileURLToPath(new URL("../results/", import.meta.url));

export function save(name: string, data: unknown) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${dir}${name}.json`, JSON.stringify(data, null, 1));
}

export function table(title: string, rows: Record<string, unknown>[]) {
  console.log(`\n### ${title}\n`);
  if (!rows.length) return;
  const ks = Object.keys(rows[0]!);
  console.log(`| ${ks.join(" | ")} |\n|${ks.map(() => "---").join("|")}|`);
  for (const r of rows) console.log(`| ${ks.map((k) => r[k]).join(" | ")} |`);
}

/** Same seed list everywhere; results are averaged or pooled over it. */
export const SEEDS = [1, 2, 3];
