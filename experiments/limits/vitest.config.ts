import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// RUNTIME=/path/to/runtime runs the suite against another copy of the runtime.
const rt = process.env.RUNTIME ?? fileURLToPath(new URL("../../runtime", import.meta.url));

export default defineConfig({
  resolve: { alias: { "@rt": `${rt}/src/core`, "@ex": `${rt}/examples` } },
  test: { include: ["tests/**/*.test.ts"], environment: "node", testTimeout: 120_000 },
});
