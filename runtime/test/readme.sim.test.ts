/** The quick start in the README is the code in `examples/quick-start/`, which is type-checked and tested. */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const read = (path: string) => readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", path), "utf8");

it("the README shows the files of the quick start", () => {
  const readme = read("README.md");
  for (const file of ["ticket-sale.ts", "ticket-sale.test.ts", "worker.ts", "wrangler.jsonc"]) expect(readme, file).toContain(read(`examples/quick-start/${file}`).trim());
});
