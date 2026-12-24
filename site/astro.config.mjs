// @ts-check
import { defineConfig } from "astro/config";
import mdx from "@astrojs/mdx";
import fs from "node:fs";

// A tiny TextMate grammar so Blood code is highlighted as Blood, not as Rust.
const blood = JSON.parse(fs.readFileSync(new URL("./src/lib/blood.tmLanguage.json", import.meta.url), "utf8"));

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
  // The Blood kernel lives outside site/ (../blood/ticket_sale.wasm); let the dev server read it.
  vite: { server: { fs: { allow: [".."] } } },
  devToolbar: { enabled: false },
  telemetry: false,
});
