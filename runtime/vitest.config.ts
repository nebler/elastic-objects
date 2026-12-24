import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      {
        test: { name: "sim", include: ["test/**/*.sim.test.ts", "test/sim.test.ts", "test/policy.test.ts", "examples/quick-start/*.test.ts"], environment: "node", testTimeout: 120_000 },
      },
      {
        plugins: [cloudflareTest({ wrangler: { configPath: "./test/worker/wrangler.jsonc" } })],
        test: { name: "workers", include: ["test/workers.test.ts"], testTimeout: 60_000 },
      },
    ],
  },
});
