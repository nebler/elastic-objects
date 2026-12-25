/** npm run show -- damage|remedies|tight [plain|elastic]: the result files as tables. */
import { readFileSync } from "node:fs";
const [set = "damage", only] = process.argv.slice(2);
const columns: [string, string][] = [["events", "events"], ["doneTwice", "done twice"], ["neverDone", "never done"], ["unheard", "done, unheard"], ["sharedLeases", "shared lease"], ["repeatedCents", "¢ on repeated turns"], ["strandedCents", "¢ stranded"], ["overdrawnCents", "¢ used twice"], ["overBudgetCents", "¢ over budget"], ["clashes", "key clashes"], ["contractBroken", "contract broken"], ["boardBroken", "board broken"], ["moneyMinted", "minted"], ["finishSeconds", "s to finish"]];
for (const mode of only ? [only] : ["plain", "elastic"]) {
  const { rows, ...about } = JSON.parse(readFileSync(new URL(`../results/${set}-${mode}.json`, import.meta.url), "utf8"));
  console.log(`\n${mode}: ${about.kind}, ${about.seeds} seeds, ${about.agents} agents, ${about.tasks} tasks, budget ${about.budgetCents}¢ per run; sums over all seeds\n`);
  console.log(`| rules | event | ${columns.map(([, t]) => t).join(" | ")} |\n|---|---|${columns.map(() => "---:").join("|")}|`);
  for (const r of rows) console.log(`| ${r.rules} | ${r.event} | ${columns.map(([k]) => r[k]).join(" | ")} |`);
}
