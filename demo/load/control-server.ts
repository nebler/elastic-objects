// Control server: lets the dashboard start/stop load scenarios.
//
//   BACKEND=http://localhost:8787 bun run demo/load/control-server.ts   # :8788
//
// GET  /control/status                  -> RunnerStatus (client-side metrics per mode)
// GET  /control/scenarios               -> [{ name, description, durationS }]
// POST /control/start { scenario, scale?, tickets?, drive? }
// POST /control/stop
// POST /control/reset { tickets? }      -> resets both modes on the backend
// POST /control/drive { rate?, weights?, mix?, easeS? }  -> steer the running crowd
// *    /*                               -> static files from STATIC, if set (the built dashboard)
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
  timeoutMs: 5000,
  onLog: (m) => console.log(`[load] ${m}`),
});

const STATIC = process.env.STATIC;

/**
 * Host check: how long a request that skips the objects (no modelled delay)
 * takes. If this climbs, the laptop is the bottleneck and the numbers on
 * screen say more about it than about the objects.
 */
let hostMs = 0;
setInterval(async () => {
  const t0 = performance.now();
  await fetch(`${BACKEND}/api/config`, { signal: AbortSignal.timeout(3000) }).then((r) => r.text()).catch(() => {});
  hostMs = hostMs * 0.6 + (performance.now() - t0) * 0.4;
}, 500);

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

    if (p === "/control/status") return json({ ...runner.status(), backend: BACKEND, scale: DEFAULT_SCALE, hostMs: Math.round(hostMs * 10) / 10 });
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
    if (p === "/control/drive" && req.method === "POST") {
      const body: any = await req.json().catch(() => ({}));
      const ok = runner.drive(body);
      return json(ok ? { ok } : { ok, error: "no scenario is running" }, ok ? 200 : 409);
    }
    if (p === "/control/start" && req.method === "POST") {
      const body: any = await req.json().catch(() => ({}));
      const sc = makeScenarios(Number(body.scale) || DEFAULT_SCALE)[body.scenario];
      if (!sc) return json({ ok: false, error: `unknown scenario ${body.scenario}` }, 400);
      try {
        const tickets = Number(body.tickets) || sc.resetTickets;
        await runner.start({ ...sc, resetTickets: tickets }, body.drive);
      } catch (e) {
        return json({ ok: false, error: String(e) }, 502);
      }
      return json({ ok: true, scenario: sc.name });
    }
    if (STATIC && req.method === "GET" && !p.includes("..")) {
      const f = Bun.file(STATIC + (p === "/" ? "/index.html" : p));
      if (await f.exists()) return new Response(f, { headers: { "cache-control": "no-cache" } });
    }
    return json({ error: "not found" }, 404);
  },
});
console.log(`control server on http://localhost:${PORT}  -> backend ${BACKEND}  modes ${MODES.join(",")}  scale ${DEFAULT_SCALE}`);
