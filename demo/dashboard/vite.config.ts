import { defineConfig } from "vite";

// In dev, /api goes to the backend (W1's `wrangler dev` or the mock, both on :8787)
// and /control goes to the load generator's control server (:8788).
const API = process.env.API_TARGET ?? "http://localhost:8787";
const CONTROL = process.env.CONTROL_TARGET ?? "http://localhost:8788";

export default defineConfig({
  base: "./",
  server: {
    port: 5173,
    proxy: {
      "/api": { target: API, changeOrigin: true },
      "/control": { target: CONTROL, changeOrigin: true },
    },
  },
  build: { outDir: "dist", emptyOutDir: true, target: "es2022" },
});
