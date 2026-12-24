// Control server: lets the dashboard start/stop load scenarios.
//
//   BACKEND=http://localhost:8787 bun run demo/load/control-server.ts   # :8788
//
// GET  /control/status                  -> RunnerStatus (client-side metrics per mode)
// GET  /control/scenarios               -> [{ name, description, durationS }]
// POST /control/start { scenario, scale? }
// POST /control/stop
// POST /control/reset { tickets? }      -> resets both modes on the backend
// *    /api/*                           -> proxied to BACKEND (so one origin works too)

import { LoadRunner, makeScenarios, type Mode } from "./lib.ts";

const BACKEND = (process.env.BACKEND ?? "http://localhost:8787").replace(/\/$/, "");
const PORT = Number(process.env.PORT ?? 8788);
const MODES = (process.env.MODES ?? "plain,elastic").split(",") as Mode[];
const DEFAULT_SCALE = Number(process.env.SCALE ?? 1);

const runner = new LoadRunner({
  baseUrl: BACKEND,
  modes: MODES,
  maxInflight: Number(process.env.MAX_INFLIGHT ?? 4096),
  onLog: (m) => console.log(`[load] ${m}`),
});

const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "content-type",
  "access-control-allow-methods": "GET,POST,OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...cors } });

Bun.serve({
  port: PORT,
  idleTimeout: 30,
  async fetch(req) {
    const url = new URL(req.url);
    if (req.method === "OPTIONS") return new Response(null, { headers: cors });
    const p = url.pathname;

    if (p.startsWith("/api/")) {
      const r = await fetch(BACKEND + p + url.search, {
        method: req.method,
        headers: { "content-type": req.headers.get("content-type") ?? "application/json" },
        body: req.method === "GET" || req.method === "HEAD" ? undefined : await req.arrayBuffer(),
      }).catch((e) => json({ ok: false, reason: "error", detail: String(e) }, 502));
      const h = new Headers(r.headers);
      for (const [k, v] of Object.entries(cors)) h.set(k, v);
      h.delete("content-encoding");
      return new Response(await r.arrayBuffer(), { status: r.status, headers: h });
    }

    if (p === "/control/status") return json({ ...runner.status(), backend: BACKEND, scale: DEFAULT_SCALE });
    if (p === "/control/scenarios")
      return json(Object.values(makeScenarios(DEFAULT_SCALE)).map(({ name, description, durationS }) => ({ name, description, durationS })));
    if (p === "/control/stop" && req.method === "POST") {
      runner.stop();
      return json({ ok: true });
    }
    if (p === "/control/reset" && req.method === "POST") {
      const body: any = await req.json().catch(() => ({}));
      runner.stop("reset");
      try {
        await runner.reset(Number(body.tickets) || 10000);
      } catch (e) {
        return json({ ok: false, error: String(e) }, 502);
      }
      return json({ ok: true });
    }
    if (p === "/control/start" && req.method === "POST") {
      const body: any = await req.json().catch(() => ({}));
      const sc = makeScenarios(Number(body.scale) || DEFAULT_SCALE)[body.scenario];
      if (!sc) return json({ ok: false, error: `unknown scenario ${body.scenario}` }, 400);
      try {
        await runner.start(sc);
      } catch (e) {
        return json({ ok: false, error: String(e) }, 502);
      }
      return json({ ok: true, scenario: sc.name });
    }
    return json({ error: "not found" }, 404);
  },
});
console.log(`control server on http://localhost:${PORT}  -> backend ${BACKEND}  modes ${MODES.join(",")}  scale ${DEFAULT_SCALE}`);
