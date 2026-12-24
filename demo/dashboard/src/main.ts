import "./style.css";
import { Chart, niceMax } from "./chart";
import { REGIONS, REGION_LABEL, WorldMap, type Region } from "./map";

// ------------------------------------------------------------------ types

type Mode = "plain" | "elastic";
interface Ev { t: number; kind: string; region: string; detail?: string; from?: string; to?: string }
interface Stats {
  mode: Mode;
  leaderRegion: string;
  copies: Partial<Record<Region, number>>;
  shares: Partial<Record<Region, number>>;
  opsPerSec: { read: number; merge: number; exclusive: number };
  errorsPerSec: number;
  p50Ms: number;
  p99Ms: number;
  sold: number;
  remaining: number;
  joined: number;
  events: Ev[];
  pool?: number;
}
interface ClientMode { okPerSec: number; errPerSec: number; errorRate: number; p50Ms: number; p99Ms: number; reasons: Record<string, number> }
interface ControlStatus {
  running: boolean;
  scenario: string | null;
  description: string | null;
  elapsedS: number;
  durationS: number;
  frame: { rate: number; weights: Record<Region, number> } | null;
  modes: Partial<Record<Mode, ClientMode>>;
  finishedReason: string | null;
  startedAt: number | null;
}
interface Audit { sold: number; uniqueBuyers: number; duplicateTickets: number; oversold: number; ok: boolean }

// ------------------------------------------------------------------ config

const params = new URLSearchParams(location.search);
const API = (params.get("api") ?? "").replace(/\/$/, "");
const TOTAL = Number(params.get("tickets") ?? 10000);
const POLL_MS = 500;
const HISTORY = 120; // points (60 s at 2 Hz)
const CONTROL_CANDIDATES = [params.get("control"), "/control", "http://localhost:8788/control"].filter(Boolean) as string[];

const $ = <T extends HTMLElement = HTMLElement>(sel: string, root: ParentNode = document) => root.querySelector(sel) as T;
const fmt = (n: number) => Math.round(n).toLocaleString("en-US");
const fmtK = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : `${Math.round(n)}`);
const isRegion = (r: unknown): r is Region => typeof r === "string" && (REGIONS as readonly string[]).includes(r);
$("#total-label").textContent = fmt(TOTAL);

/** Stats, or a human-readable reason they are unavailable (e.g. elastic "not reset yet"). */
async function getStats(mode: Mode): Promise<Stats | string> {
  try {
    const r = await fetch(`${API}/api/${mode}/stats`, { signal: AbortSignal.timeout(2500) });
    const body = await r.json().catch(() => null);
    if (body && typeof body.remaining === "number") return body as Stats;
    return body?.detail ?? body?.reason ?? `http ${r.status}`;
  } catch {
    return "backend unreachable";
  }
}

async function getJSON<T>(url: string, init?: RequestInit, timeoutMs = 2500): Promise<T> {
  const r = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  if (!r.ok && r.status !== 503) throw new Error(`${r.status}`);
  return r.json() as Promise<T>;
}
const post = (url: string, body: unknown) =>
  getJSON(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }, 8000);

// ------------------------------------------------------------------ pane

class Pane {
  root: HTMLElement;
  map: WorldMap;
  tput: Chart;
  lat: Chart;
  served: number[] = new Array(HISTORY).fill(0);
  failed: number[] = new Array(HISTORY).fill(0);
  p99: number[] = new Array(HISTORY).fill(0);
  stats: Stats | null = null;
  reachable = true;
  private seen = new Set<string>();
  private primed = false;
  private shownRemaining = TOTAL;
  private targetRemaining = TOTAL;
  audit: Audit | null = null;
  soldOutAt: number | null = null;

  constructor(public mode: Mode, host: HTMLElement) {
    const elastic = mode === "elastic";
    this.root = document.createElement("section");
    this.root.className = `pane ${mode}`;
    this.root.innerHTML = `
      <header class="pane-head">
        <div>
          <h2>${elastic ? "Elastic object" : "Durable Object"}</h2>
          <div class="tag">${elastic ? "elastic · copies follow the crowd, leader migrates, stock held as escrow shares" : "plain · one object, home in us-east"}</div>
        </div>
        <span class="chip" data-k="chip">idle</span>
      </header>
      <div class="counters">
        <div class="tickets">
          <div class="big" data-k="remaining">${fmt(TOTAL)}</div>
          <div class="lbl">tickets remaining</div>
          <div class="soldbar"><div data-k="soldbar"></div></div>
          <div class="lbl small"><span data-k="sold">0</span> sold · <span data-k="joined">0</span> in queue</div>
        </div>
        <div class="oversold">
          <div class="big2" data-k="oversold">0</div>
          <div class="lbl">oversold</div>
        </div>
      </div>
      <div class="kpis">
        <div><b data-k="ops">0</b><span>served ops/s</span></div>
        <div><b data-k="err">0%</b><span>errors</span></div>
        <div><b data-k="p99">0</b><span>p99 ms</span></div>
        <div><b data-k="copies">1</b><span>copies</span></div>
        <div><b data-k="leader">us-east</b><span>${elastic ? "leader" : "home"}</span></div>
      </div>
      <div class="mapwrap" data-k="map"></div>
      <div class="charts">
        <figure><figcaption>throughput <span class="lg served">served</span> <span class="lg failed">failed</span></figcaption><canvas data-k="tput"></canvas></figure>
        <figure><figcaption>p99 latency, ms</figcaption><canvas data-k="lat"></canvas></figure>
      </div>
      <ol class="events" data-k="events"><li class="empty">${elastic ? "no events yet" : "one object in one place: nothing to spawn, nothing to move"}</li></ol>`;
    host.appendChild(this.root);
    this.map = new WorldMap(this.k("map"), elastic);
    this.tput = new Chart(this.k("tput") as HTMLCanvasElement);
    this.lat = new Chart(this.k("lat") as HTMLCanvasElement);
    requestAnimationFrame(() => this.animate());
  }

  k(key: string) {
    return $(`[data-k="${key}"]`, this.root);
  }

  private animate() {
    const d = this.targetRemaining - this.shownRemaining;
    if (Math.abs(d) > 0.5) {
      this.shownRemaining += d * 0.18;
      this.k("remaining").textContent = fmt(Math.abs(this.targetRemaining - this.shownRemaining) < 1 ? this.targetRemaining : this.shownRemaining);
    }
    requestAnimationFrame(() => this.animate());
  }

  update(res: Stats | string, client: ClientMode | undefined) {
    this.reachable = typeof res !== "string";
    if (typeof res === "string") {
      const chip = this.k("chip");
      chip.textContent = res === "not reset yet" ? "not started · press Reset" : res;
      chip.className = res === "not reset yet" ? "chip warn" : "chip bad";
      this.stats = null;
      return;
    }
    const s = res;
    this.stats = s;
    const srvOps = s.opsPerSec.read + s.opsPerSec.merge + s.opsPerSec.exclusive;
    const ok = client ? client.okPerSec : srvOps;
    const err = client ? client.errPerSec : s.errorsPerSec;
    const p99 = client && client.okPerSec + client.errPerSec > 0 ? client.p99Ms : s.p99Ms;
    const errRate = ok + err > 0 ? err / (ok + err) : 0;
    push(this.served, ok);
    push(this.failed, err);
    push(this.p99, p99);

    this.targetRemaining = s.remaining;
    if (s.remaining <= 0) this.soldOutAt ??= Date.now();
    else this.soldOutAt = null;
    this.k("sold").textContent = fmt(s.sold);
    this.k("joined").textContent = fmt(s.joined);
    (this.k("soldbar") as HTMLElement).style.width = `${Math.min(100, (s.sold / TOTAL) * 100)}%`;
    const oversold = this.audit ? this.audit.oversold : Math.max(0, s.sold - TOTAL);
    this.k("oversold").textContent = fmt(oversold);
    this.k("oversold").parentElement!.classList.toggle("bad", oversold > 0);
    this.k("ops").textContent = fmt(ok);
    this.k("err").textContent = `${(errRate * 100).toFixed(errRate > 0 && errRate < 0.1 ? 1 : 0)}%`;
    this.k("err").classList.toggle("bad", errRate > 0.02);
    this.k("p99").textContent = fmt(p99);
    this.k("p99").classList.toggle("warn", p99 > 250);
    const copies = REGIONS.reduce((a, r) => a + (s.copies[r] ?? 0), 0);
    this.k("copies").textContent = String(copies);
    this.k("leader").textContent = s.leaderRegion;

    // chip
    const chip = this.k("chip");
    if (s.remaining <= 0) [chip.textContent, chip.className] = ["sold out", "chip done"];
    else if (errRate > 0.1) [chip.textContent, chip.className] = [`overloaded · failing ${(errRate * 100).toFixed(0)}%`, "chip bad"];
    else if (errRate > 0.01 || p99 > 300) [chip.textContent, chip.className] = ["strained", "chip warn"];
    else if (ok > 1) [chip.textContent, chip.className] = ["healthy", "chip ok"];
    else [chip.textContent, chip.className] = ["idle", "chip"];

    // map
    this.map.setCopies(s.copies);
    this.map.setShares(s.shares ?? {});
    if (isRegion(s.leaderRegion)) this.map.setLeader(s.leaderRegion);
    this.map.setPool(typeof s.pool === "number" ? s.pool : null);
    if (this.mode === "plain") this.map.setStrain(Math.max(errRate * 1.6, (p99 - 200) / 600));
    this.events(s.events ?? []);
  }

  private events(evs: Ev[]) {
    const fresh: Ev[] = [];
    for (const e of evs) {
      const key = `${e.t}|${e.kind}|${e.region}|${e.detail ?? ""}`;
      if (this.seen.has(key)) continue;
      this.seen.add(key);
      fresh.push(e);
    }
    if (this.seen.size > 2000) this.seen = new Set([...this.seen].slice(-500));
    if (!this.primed) {
      // don't replay history on first load
      this.primed = true;
      fresh.slice(-5).forEach((e) => this.logEvent(e));
      return;
    }
    for (const e of fresh) {
      const r = e.region;
      if (e.kind === "spawn" && isRegion(r)) this.map.pulse(r, "spawn");
      else if (e.kind === "retire" && isRegion(r)) this.map.pulse(r, "retire");
      else if (e.kind === "borrow") {
        const { from, to } = borrowEnds(e, this.stats?.leaderRegion);
        if (from && to) this.map.borrow(from, to, amountOf(e.detail));
      } else if (e.kind === "reclaim" && isRegion(r)) this.map.pulse(r, "spawn");
      else if (e.kind === "leader_move" && isRegion(r)) this.map.setLeader(r);
      if (e.kind === "sync") continue; // too chatty for the log
      this.logEvent(e);
    }
  }

  private logEvent(e: Ev) {
    const ol = this.k("events");
    ol.querySelector(".empty")?.remove();
    // collapse bursts of the same kind+region so spawns/leader moves stay visible
    const head = ol.firstElementChild as HTMLElement | null;
    if (head && head.dataset.kind === e.kind && (e.kind === "borrow" || head.dataset.region === e.region)) {
      const n = Number(head.dataset.n ?? 1) + 1;
      head.dataset.n = String(n);
      head.querySelector("time")!.textContent = new Date(e.t > 1e12 ? e.t : Date.now()).toLocaleTimeString("en-GB", { hour12: false });
      head.querySelector(".k")!.textContent = `${e.kind.replace("_", " ")} ×${n}`;
      if (e.kind === "borrow") head.querySelector(".d")!.innerHTML = `latest into <b>${e.region}</b> ${escapeHtml(e.detail ?? "")}`;
      return;
    }
    const li = document.createElement("li");
    li.dataset.kind = e.kind;
    li.dataset.region = e.region;
    li.className = `ev ${e.kind}`;
    const time = new Date(e.t > 1e12 ? e.t : Date.now()).toLocaleTimeString("en-GB", { hour12: false });
    const verb: Record<string, string> = { spawn: "spawned copy in", retire: "retired copy in", leader_move: "leader moved to", borrow: "borrowed shares into", reclaim: "leader reclaimed shares in", reset: "reset in" };
    li.innerHTML = `<time>${time}</time><span class="k">${e.kind.replace("_", " ")}</span><span class="d">${verb[e.kind] ?? ""} <b>${e.region}</b> ${escapeHtml(e.detail ?? "")}</span>`;
    ol.prepend(li);
    while (ol.children.length > 4) ol.lastElementChild!.remove();
  }

  resetAudit() {
    this.audit = null;
  }
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}
function push(a: number[], v: number) {
  a.push(Number.isFinite(v) ? v : 0);
  a.shift();
}
/** Contract leaves `detail` free-form; accept explicit from/to or any other region named in detail. */
function borrowEnds(e: Ev, leader?: string): { from?: Region; to?: Region } {
  let to = isRegion(e.to) ? e.to : isRegion(e.region) ? e.region : undefined;
  let from = isRegion(e.from) ? e.from : undefined;
  if (!from && e.detail) {
    const m = e.detail.match(/(us-east|us-west|eu|asia|sa)/g)?.filter((x) => x !== to);
    if (m?.length) from = m[0] as Region;
    // "eu->asia" style: first region is donor, second borrower
    const pair = e.detail.match(/(us-east|us-west|eu|asia|sa)\s*(?:->|→|to)\s*(us-east|us-west|eu|asia|sa)/);
    if (pair) [from, to] = [pair[1] as Region, pair[2] as Region];
  }
  // no donor named: shares come from the leader's pool
  if (!from && isRegion(leader) && leader !== to) from = leader;
  return { from, to };
}
function amountOf(detail?: string) {
  const m = detail?.match(/\d+/);
  return m ? `+${m[0]}` : "";
}

// ------------------------------------------------------------------ app

const panesHost = $("#panes");
const panes: Record<Mode, Pane> = { plain: new Pane("plain", panesHost), elastic: new Pane("elastic", panesHost) };

let control: string | null = null;
let controlStatus: ControlStatus | null = null;
let lastProbe = 0;

async function probeControl() {
  lastProbe = Date.now();
  for (const c of CONTROL_CANDIDATES) {
    try {
      const s = await getJSON<ControlStatus>(`${c}/status`, undefined, 1500);
      if (s && typeof s.running === "boolean") {
        control = c;
        return s;
      }
    } catch {}
  }
  control = null;
  return null;
}

let busy = false;
async function poll() {
  if (busy) return;
  busy = true;
  try {
    const statsP = (["plain", "elastic"] as Mode[]).map(getStats);
    let cs: ControlStatus | null = null;
    if (control) cs = await getJSON<ControlStatus>(`${control}/status`).catch(() => null);
    if (!cs && (!control || Date.now() - lastProbe > 4000)) cs = await probeControl();
    controlStatus = cs;
    const [ps, es] = await Promise.all(statsP);
    panes.plain.update(ps, cs?.modes.plain);
    panes.elastic.update(es, cs?.modes.elastic);
    drawCharts();
    renderStatus();
  } finally {
    busy = false;
  }
}

function drawCharts() {
  const all = [panes.plain, panes.elastic];
  const tMax = niceMax(Math.max(...all.flatMap((p) => p.served.map((v, i) => Math.max(v, p.failed[i])))), 500);
  const lMax = niceMax(Math.max(...all.flatMap((p) => p.p99)), 50);
  for (const p of all) {
    p.tput.draw(
      [
        { values: p.served, color: "#58c4dd", fill: "rgba(88,196,221,0.22)" },
        { values: p.failed, color: "#d9785f", fill: "rgba(217,120,95,0.18)" },
      ],
      tMax,
      fmtK,
      p.mode === "plain" ? { value: 1000, label: "one object's ceiling" } : undefined,
    );
    p.lat.draw([{ values: p.p99, color: "#e0a96d", width: 1.8 }], lMax, (v) => `${Math.round(v)}`);
  }
}

function renderStatus() {
  const cs = controlStatus;
  const text = $("#status-text");
  const bar = $("#progress-bar");
  const buttons = document.querySelectorAll<HTMLButtonElement>("#buttons button[data-scenario], #stop");
  buttons.forEach((b) => (b.disabled = !control));
  if (!control) {
    text.innerHTML = `load generator offline · run <code>bun run demo/load/control-server.ts</code>`;
    bar.style.width = "0%";
  } else if (cs?.running) {
    const rate = cs.frame?.rate ?? 0;
    text.innerHTML = `<b>${cs.scenario}</b> · ${Math.floor(cs.elapsedS)}s / ${cs.durationS}s · offering <b>${fmt(rate)}</b> ops/s to each backend`;
    bar.style.width = `${Math.min(100, (cs.elapsedS / Math.max(1, cs.durationS)) * 100)}%`;
  } else {
    text.innerHTML = cs?.scenario ? `<b>${cs.scenario}</b> ${cs.finishedReason ?? "finished"} · pick a scenario` : "idle · pick a scenario";
    bar.style.width = cs?.scenario ? "100%" : "0%";
  }
  document.querySelectorAll<HTMLButtonElement>("#buttons button[data-scenario]").forEach((b) =>
    b.classList.toggle("on", !!cs?.running && cs.scenario === b.dataset.scenario),
  );

  // crowd distribution
  const w = cs?.running ? cs.frame?.weights ?? null : null;
  const crowd = $("#crowd");
  crowd.innerHTML = REGIONS.map(
    (r) => `<span class="cb"><i style="height:${Math.round((w?.[r] ?? 0) * 100)}%"></i><em>${REGION_LABEL[r]}</em></span>`,
  ).join("");
  const intensity = Math.max(0.35, Math.min(1, (cs?.frame?.rate ?? 0) / 4000));
  panes.plain.map.setCrowd(w, intensity);
  panes.elastic.map.setCrowd(w, intensity);

  // audit availability
  const soldOut = (["plain", "elastic"] as Mode[]).filter((m) => panes[m].stats && panes[m].stats!.remaining <= 0);
  const audit = $<HTMLButtonElement>("#audit");
  audit.disabled = soldOut.length === 0;
  audit.classList.toggle("ready", soldOut.length > 0);
  audit.title = soldOut.length ? "Count every ticket sold, by both backends" : "Available once tickets sell out";
}

// ------------------------------------------------------------------ controls

document.querySelectorAll<HTMLButtonElement>("#buttons button[data-scenario]").forEach((b) =>
  b.addEventListener("click", async () => {
    if (!control) return;
    if (b.dataset.scenario === "sellout") {
      panes.plain.resetAudit();
      panes.elastic.resetAudit();
    }
    b.classList.add("pending");
    await post(`${control}/start`, { scenario: b.dataset.scenario }).catch((e) => console.warn(e));
    b.classList.remove("pending");
    poll();
  }),
);
$("#stop").addEventListener("click", () => control && post(`${control}/stop`, {}).then(poll));
$("#reset").addEventListener("click", async () => {
  panes.plain.resetAudit();
  panes.elastic.resetAudit();
  if (control) await post(`${control}/reset`, { tickets: TOTAL }).catch(() => null);
  else await Promise.all((["plain", "elastic"] as Mode[]).map((m) => post(`${API}/api/${m}/reset`, { tickets: TOTAL }).catch(() => null)));
  poll();
});
$("#audit").addEventListener("click", runAudit);
$("#overlay").addEventListener("click", (e) => {
  if (e.target === e.currentTarget || (e.target as HTMLElement).closest(".close")) $("#overlay").hidden = true;
});
document.addEventListener("keydown", (e) => e.key === "Escape" && ($("#overlay").hidden = true));

async function runAudit() {
  const results = await Promise.all(
    (["plain", "elastic"] as Mode[]).map((m) => getJSON<Audit>(`${API}/api/${m}/audit`, undefined, 8000).catch(() => null)),
  );
  const [pa, ea] = results;
  panes.plain.audit = pa;
  panes.elastic.audit = ea;
  const col = (title: string, a: Audit | null, delay: number) => {
    if (!a) return `<div class="acol"><h3>${title}</h3><p class="dim">audit unavailable</p></div>`;
    const row = (label: string, v: number, cls = "", i = 0) =>
      `<div class="arow ${cls}" style="animation-delay:${delay + i * 180}ms"><span>${label}</span><b data-count="${v}">0</b></div>`;
    return `<div class="acol ${a.ok ? "ok" : "bad"}"><h3>${title}</h3>
      ${row("tickets sold", a.sold, "", 0)}
      ${row("unique buyers", a.uniqueBuyers, "", 1)}
      ${row("duplicate tickets", a.duplicateTickets, a.duplicateTickets ? "bad" : "zero", 2)}
      ${row("oversold", a.oversold, a.oversold ? "bad" : "zero", 3)}
      <div class="verdict" style="--d:${delay + 900}ms">
        <svg viewBox="0 0 52 52" class="${a.ok ? "check" : "cross"}"><circle cx="26" cy="26" r="24"/>${
          a.ok ? '<path d="M14 27 l8 8 l16 -18"/>' : '<path d="M17 17 L35 35 M35 17 L17 35"/>'
        }</svg>
        <span>${a.ok ? "every ticket accounted for" : "audit failed"}</span>
      </div></div>`;
  };
  const both = pa?.ok && ea?.ok;
  $("#reveal").innerHTML = `
    <button class="close" aria-label="Close">×</button>
    <div class="eyebrow">audit</div>
    <h2>${both ? "Zero oversold. Zero duplicates." : "Audit results"}</h2>
    <p class="dim">Every ticket ID and buyer, counted after the sale, against the ${fmt(TOTAL)} that existed.</p>
    <div class="acols">${col("Durable Object", pa, 200)}${col("Elastic object", ea, 500)}</div>
    ${pa && ea && speedup() ? `<p class="foot">${speedup()}</p>` : ""}`;
  $("#overlay").hidden = false;
  // count-up
  $("#reveal").querySelectorAll<HTMLElement>("[data-count]").forEach((b) => {
    const target = Number(b.dataset.count);
    const delay = parseFloat((b.parentElement as HTMLElement).style.animationDelay) || 0;
    const t0 = performance.now() + delay;
    const step = (now: number) => {
      const k = Math.max(0, Math.min(1, (now - t0) / 900));
      const e = 1 - Math.pow(1 - k, 3);
      b.textContent = fmt(target * e);
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
}

function speedup() {
  const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
  const rate = (p: Pane) => {
    const ok = sum(p.served), bad = sum(p.failed);
    return ok + bad ? bad / (ok + bad) : 0;
  };
  const pr = rate(panes.plain), er = rate(panes.elastic);
  const start = controlStatus?.scenario === "sellout" ? controlStatus.startedAt : null;
  const pt = panes.plain.soldOutAt, et = panes.elastic.soldOutAt;
  const secs = (t: number) => `${((t - start!) / 1000).toFixed(1)} s`;
  if (start && pt && et)
    return `The elastic object sold out in ${secs(et)}; the single object took ${secs(pt)}, failing ${(pr * 100).toFixed(0)}% of requests on the way. Neither oversold a seat.`;
  if (start && et && !pt)
    return `The elastic object sold out in ${secs(et)} while the single object was still selling, failing ${(pr * 100).toFixed(0)}% of requests. Neither oversold a seat.`;
  if (pr > er + 0.01)
    return `The elastic object served the same crowd with ${(er * 100).toFixed(1)}% errors where the single object failed ${(pr * 100).toFixed(0)}%, without overselling a seat.`;
  return "";
}

setInterval(poll, POLL_MS);
poll();
