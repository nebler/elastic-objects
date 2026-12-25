import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      { test: { name: "failover", include: ["tests/**/*.test.ts"], environment: "node", testTimeout: 600_000 } },
      // The runtime's own simulator tests, on the patched core with failover off.
      { test: { name: "runtime", include: ["build/test/**/*.sim.test.ts", "build/test/sim.test.ts", "build/test/policy.test.ts"], environment: "node", testTimeout: 600_000 } },
    ],
  },
});
