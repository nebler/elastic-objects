import { build } from "esbuild";
const root = new URL("..", import.meta.url).pathname;
await build({ entryPoints: [root + "src/main.js"], bundle: true, format: "esm", minify: true, outfile: root + "dist/film.js", loader: { ".json": "json" }, alias: { "trace-data": process.env.TRACE ?? root + "data/trace.json" }, target: "chrome120", logLevel: "warning" });
