// One side of the comparison: numbers, the offered/answered/refused bar, map, charts.
import type { ClientMode, Ev, Mode, Stats } from "./api";
import { Chart } from "./chart";
import { REGIONS, REGION_LABEL, WorldMap, type Region } from "./map";

export const HISTORY = 120; // 60 s at 2 Hz
export const fmt = (n: number) => Math.round(n).toLocaleString("en-US");
const isRegion = (r: unknown): r is Region => REGIONS.includes(r as Region);
export const copiesOf = (s: Stats | null) => REGIONS.reduce((a, r) => a + (s?.copies[r] ?? 0), 0);
/** "210 tokens to eu/2" -> 210 */
export const amount = (e: Ev) => Number(e.detail?.match(/\d+/)?.[0] ?? 0);

export class Pane {
  root: HTMLElement;
  map: WorldMap;
  tput: Chart;
  lat: Chart;
  offered = new Array<number>(HISTORY).fill(0);
  answered = new Array<number>(HISTORY).fill(0);
  refused = new Array<number>(HISTORY).fill(0);
  p99 = new Array<number>(HISTORY).fill(0);
  stats: Stats | null = null;
  /** When stats last arrived (performance.now()). */
  seenAt = performance.now();
  client: ClientMode | null = null;
  /** Every event seen since the last reset, oldest first. */
  events: Ev[] = [];
  private seen = new Set<string>();
  private epoch: number | undefined;
  private primed = false;
  private eased = new Map<string, { el: HTMLElement; shown: number; want: number; fmt: (n: number) => string }>();

  constructor(public mode: Mode, host: HTMLElement) {
    const elastic = mode === "elastic";
    this.root = document.createElement("section");
    this.root.className = `pane ${mode}`;
    this.root.innerHTML = `
      <header class="pane-head">
        <h2>${elastic ? "Elastic object" : "Durable Object"}</h2>
        <span class="tag" data-k="tag">${elastic ? "copies itself to where the crowd is" : "one object, in one place"}</span>
        <span class="chip" data-k="chip">waiting</span>
      </header>
      <div class="nums">
        <div class="n-left"><b data-k="left">0</b><span>tickets left</span></div>
        <div><b data-k="offered">0</b><span>requests/s sent</span></div>
        <div class="n-ok"><b data-k="answered">0</b><span>answered/s</span></div>
        <div class="n-no"><b data-k="refused">0</b><span>refused/s</span></div>
        <div><b><i data-k="wait">0</i><small> ms</small></b><span>typical wait</span></div>
      </div>
      <div class="loadbar" role="img" aria-label="Requests answered and refused, against one object's limit">
        <div class="lb-track"><div class="lb-ok" data-k="barok"></div><div class="lb-no" data-k="barno"></div></div>
        <div class="lb-cap" data-k="cap"><em data-k="caplabel"></em></div>
      </div>
      <div class="mapwrap" data-k="map">
        <ul class="legend">${
          elastic
            ? '<li class="l-copy">a copy</li><li class="l-leader">the leader</li><li class="l-share">tickets it holds</li><li class="l-borrow">borrowing</li>'
            : '<li class="l-leader">the only object</li>'
        }<li class="l-crowd">the crowd</li></ul>
      </div>
      <div class="charts">
        <figure><figcaption><span class="lg sent">sent</span><span class="lg served">answered</span><span class="lg failed">refused</span><span class="per">requests/s, last 60 s</span></figcaption><canvas data-k="tput"></canvas></figure>
        <figure class="explore-only"><figcaption>slowest 1% of answers, ms</figcaption><canvas data-k="lat"></canvas></figure>
      </div>
      <ol class="events explore-only" data-k="events"></ol>`;
    host.appendChild(this.root);
    this.map = new WorldMap(this.k("map"), elastic);
    this.tput = new Chart(this.k("tput") as HTMLCanvasElement);
    this.lat = new Chart(this.k("lat") as HTMLCanvasElement);
    for (const k of ["left", "offered", "answered", "refused", "wait"]) this.eased.set(k, { el: this.k(k), shown: 0, want: 0, fmt });
    this.logEmpty();
    const frame = () => {
      for (const e of this.eased.values()) {
        const d = e.want - e.shown;
        if (d === 0) continue;
        e.shown = Math.abs(d) < 0.6 ? e.want : e.shown + d * 0.14;
        const t = e.fmt(e.shown);
        if (e.el.textContent !== t) e.el.textContent = t;
      }
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }

  k(key: string) {
    return this.root.querySelector(`[data-k="${key}"]`) as HTMLElement;
  }
  private set(k: string, v: number) {
    this.eased.get(k)!.want = Number.isFinite(v) ? v : 0;
  }

  update(res: Stats | string, client: ClientMode | undefined, running: boolean) {
    const chip = (t: string, c = "") => {
      const el = this.k("chip");
      if (el.textContent !== t) el.textContent = t;
      el.className = `chip ${c}`;
    };
    if (typeof res === "string") {
      if (res === "not reset yet") return chip("no sale open");
      chip(res, "bad"); // keep the last stats: one missed poll must not blank the screen
      return;
    }
    const s = (this.stats = res);
    this.seenAt = performance.now();
    this.client = client ?? null;
    const ok = client?.okPerSec ?? 0;
    const no = client?.errPerSec ?? 0;
    const sent = client?.sentPerSec ?? 0;
    for (const [a, v] of [[this.offered, sent], [this.answered, ok], [this.refused, no], [this.p99, client?.p99Ms ?? 0]] as const) {
      a.push(v);
      a.shift();
    }
    this.set("left", s.remaining);
    this.set("offered", sent);
    this.set("answered", ok);
    this.set("refused", no);
    this.set("wait", client?.p50Ms ?? 0);
    const failing = ok + no > 5 ? no / (ok + no) : 0;
    this.root.classList.toggle("refusing", failing > 0.02);

    if (s.total === 0) chip("no sale open");
    else if (s.remaining <= 0) chip("sold out", "done");
    else if (failing > 0.02) chip(`turning away ${Math.round(failing * 100)}%`, "bad");
    else if (running && ok > 1) chip("keeping up", "ok");
    else chip("waiting");

    if (this.mode === "elastic") {
      const n = copiesOf(s);
      const tag = n ? `${n} ${n === 1 ? "copy" : "copies"}, leader in ${REGION_LABEL[s.leaderRegion]}` : "one object so far";
      if (this.k("tag").textContent !== tag) this.k("tag").textContent = tag;
    }
    this.map.setCopies(s.copies);
    this.map.setShares(s.shares ?? {});
    if (isRegion(s.leaderRegion)) this.map.setLeader(s.leaderRegion);
    if (this.mode === "plain") this.map.setStrain(failing * 1.6);
    this.ingest(s);
  }

  /** `scale` is the right end of the bar and `cap` is one object's modelled limit, in requests/s. */
  bar(scale: number, cap: number) {
    const pct = (v: number) => `${Math.min(100, (v / scale) * 100)}%`;
    this.k("barok").style.width = pct(this.client?.okPerSec ?? 0);
    this.k("barno").style.width = pct(this.client?.errPerSec ?? 0);
    this.k("cap").style.left = pct(cap);
    this.k("caplabel").textContent = `one object's limit: ${fmt(cap)}/s (modelled)`;
  }

  private logEmpty() {
    this.k("events").innerHTML = `<li class="empty">${this.mode === "elastic" ? "nothing has happened yet" : "one object in one place: nothing to copy, nothing to move"}</li>`;
  }

  private ingest(s: Stats) {
    if (s.epoch !== this.epoch) {
      this.epoch = s.epoch;
      this.events = [];
      this.seen.clear();
      this.logEmpty();
    }
    for (const e of s.events ?? []) {
      const key = `${e.t}|${e.kind}|${e.region}|${e.detail ?? ""}`;
      if (this.seen.has(key)) continue;
      this.seen.add(key);
      this.events.push(e);
      if (this.primed && isRegion(e.region)) {
        if (e.kind === "spawn" || e.kind === "retire") this.map.pulse(e.region, e.kind);
        else if (e.kind === "borrow") this.map.borrow(s.leaderRegion, e.region, `+${amount(e)}`);
      }
      this.log(e);
    }
    this.primed = true;
  }

  private log(e: Ev) {
    const where = isRegion(e.region) ? REGION_LABEL[e.region] : e.region;
    const n = amount(e);
    const text: Record<string, string> = {
      spawn: `new copy in ${where}`,
      retire: `copy in ${where} retired`,
      leader_move: `leader moved to ${where}${e.detail?.match(/paused (\d+) ms/) ? `, paused ${e.detail.match(/paused (\d+) ms/)![1]} ms` : ""}`,
      borrow: `${where} borrowed ${fmt(n)} tickets`,
      reclaim: `leader took back ${fmt(n)} unused tickets`,
      reset: "sale opened",
    };
    if (!text[e.kind]) return;
    const ol = this.k("events");
    ol.querySelector(".empty")?.remove();
    let li = ol.firstElementChild as HTMLElement | null;
    // Borrows come several a second: keep one line for a run of them.
    if (!(li && li.dataset.kind === "borrow" && e.kind === "borrow")) {
      li = document.createElement("li");
      li.dataset.kind = e.kind;
      li.className = e.kind;
      ol.prepend(li);
    }
    li.innerHTML = `<time>${new Date(e.t).toLocaleTimeString("en-GB", { hour12: false })}</time><span></span>`;
    li.lastElementChild!.textContent = text[e.kind]!;
    while (ol.children.length > 5) ol.lastElementChild!.remove();
  }

  /** Forget the chart history (a new sale starts). */
  clear() {
    for (const a of [this.offered, this.answered, this.refused, this.p99]) a.fill(0);
  }
}
