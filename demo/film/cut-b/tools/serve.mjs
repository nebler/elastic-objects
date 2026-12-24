import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { join, normalize } from "node:path";
const root = new URL("..", import.meta.url).pathname, types = { html: "text/html", js: "text/javascript", mp4: "video/mp4", jpg: "image/jpeg" };
export const serve = (port) => new Promise((ok, no) => { const s = createServer(async (q, r) => { const p = normalize(decodeURIComponent(q.url.split("?")[0])).replace(/^(\.\.[/\\])+/, ""); try { const b = await readFile(join(root, p === "/" ? "index.html" : p)); r.writeHead(200, { "content-type": types[p.split(".").pop()] ?? "text/html" }); r.end(b); } catch { r.writeHead(404); r.end(); } }); s.once("error", no); s.listen(port, "127.0.0.1", () => ok(s)); });
