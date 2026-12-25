import { defineConfig } from "vitest/config";

const core = "build/build/src/core";
export default defineConfig({
  test: {
    testTimeout: 6e7,
    projects: [
      { extends: true, test: { name: "model", include: ["tests/*.test.ts"] } },
      { extends: true, test: { name: "failover", include: ["build/tests/*.test.ts"] } },
    ],
    coverage: { provider: "v8", reporter: ["json"], include: ["quorum", "vault", "leader", "journal"].map((f) => `${core}/${f}.ts`) },
  },
});
