// @ts-check
import { defineConfig } from "astro/config";
import mdx from "@astrojs/mdx";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

// A tiny TextMate grammar so Blood code is highlighted as Blood, not as Rust.
const blood = JSON.parse(fs.readFileSync(new URL("./src/lib/blood.tmLanguage.json", import.meta.url), "utf8"));
const runtime = (/** @type {string} */ file) => fileURLToPath(new URL(`../runtime/src/${file}`, import.meta.url));

// GitHub Pages project site: https://nebler.github.io/elastic-objects/
export default defineConfig({
  site: "https://nebler.github.io",
  base: "/elastic-objects",
  trailingSlash: "always",
  integrations: [mdx()],
  markdown: {
    shikiConfig: {
      theme: "github-dark-dimmed",
      langs: [blood],
      wrap: false,
    },
  },
  vite: {
    // The Blood kernel and the runtime live outside site/; let the dev server read them.
    server: { fs: { allow: [".."] } },
    // The live figures run the real runtime in the browser, under the name its users import it by.
    resolve: {
      alias: [
        { find: /^@elastic-objects\/runtime$/, replacement: runtime("index.ts") },
        { find: /^@elastic-objects\/runtime\/test$/, replacement: runtime("testing.ts") },
      ],
    },
  },
  devToolbar: { enabled: false },
  telemetry: false,
});
