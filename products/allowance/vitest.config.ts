import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      { test: { name: "sim", include: ["test/*.sim.test.ts"], environment: "node", testTimeout: 300_000 } },
      {
        plugins: [cloudflareTest({ wrangler: { configPath: "./wrangler.jsonc" }, miniflare: { bindings: { ALLOWANCE_TOKEN: "test-token", LATENCY_SCALE: "0.1" } } })],
        test: { name: "workers", include: ["test/workers.test.ts"], testTimeout: 90_000 },
      },
    ],
  },
});
