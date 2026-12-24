import "./style.css";
import { type Audit, type Config, type ControlStatus, MODES, type Mode, api, crowdIn, load } from "./api";
import { niceMax } from "./chart";
import { REGIONS, REGION_LABEL, type Region } from "./map";
import { Pane, fmt } from "./pane";
import { BEATS, CROWD, type Result, Story, TICKETS } from "./story";

const $ = <T extends HTMLElement = HTMLElement>(s: string, root: ParentNode = document) => root.querySelector(s) as T;
const panes: Record<Mode, Pane> = { plain: new Pane("plain", $("#panes")), elastic: new Pane("elastic", $("#panes")) };
let config: Config | null = null;
let status: ControlStatus | null = null;
let notice = "";

const cap = () => 1000 / (config?.cpuMs ?? 10);

// ------------------------------------------------------------------ polling

let polling = false;
let opening = false;
async function poll() {
  if (polling) return;
  polling = true;
  try {
    config ??= await api.config().catch(() => null);
    const [cs, ps, es] = await Promise.all([load.status(), api.stats("plain"), api.stats("elastic")]);
    status = cs;
    panes.plain.update(ps, cs?.modes.plain, !!cs?.running);
    panes.elastic.update(es, cs?.modes.elastic, !!cs?.running);
    // State lives in memory, so an idle sale is evicted and forgotten. Open a new one for whoever just arrived.
    if (cs && !cs.running && !story.playing && !opening && (es === "not reset yet" || (typeof ps !== "string" && ps.total === 0))) {
      opening = true;
      void load.reset(TICKETS).catch(() => {}).finally(() => setTimeout(() => (opening = false), 3000));
    }
    draw();
    renderHonest();
    renderControls();
  } finally {
    polling = false;
  }
}

/** Bars and charts share one scale across both sides. It never shrinks mid-run, so nothing jumps. */
let barScale = CROWD * 1.2;
let latScale = 100;
function draw() {
  const all = [panes.plain, panes.elastic];
  // The story keeps one fixed scale; a burst beyond it is clipped, not rescaled.
  if (document.body.dataset.mode === "explore") barScale = Math.max(barScale, niceMax(Math.max(...all.flatMap((p) => [p.offered.at(-1)!, p.answered.at(-1)! + p.refused.at(-1)!])), 100));
  latScale = niceMax(Math.max(...all.flatMap((p) => p.p99)), 100);
  for (const p of all) {
    p.bar(barScale, cap());
    p.tput.draw(
      [
        { values: p.offered, color: "#8891a5", width: 1.4, dash: [4, 4] },
        { values: p.answered, color: "#58c4dd", fill: "rgba(88,196,221,0.20)" },
        { values: p.refused, color: "#e0795f", fill: "rgba(224,121,95,0.14)" },
      ],
      barScale,
      fmt,
    );
    p.lat.draw([{ values: p.p99, color: "#c69c6d", width: 1.8 }], latScale, fmt);
  }
  const weights = status?.running ? (status.frame?.weights ?? null) : null;
  const size = Math.min(1, Math.sqrt((status?.frame?.rate ?? 0) / CROWD));
  for (const p of all) p.map.setCrowd(weights, size);
}

/** Requests this computer dropped (or timed out) itself: not the object's doing. */
const hostShed = (m: Mode) => status?.modes[m]?.totals.hostShed ?? 0;

/** What on this screen is real, what is modelled, and whether the laptop is the limit. */
function renderHonest() {
  const shed = MODES.reduce((a, m) => a + hostShed(m), 0);
  const all = MODES.reduce((a, m) => a + (status?.modes[m]?.totals.ok ?? 0) + (status?.modes[m]?.totals.err ?? 0), 0);
  const slow = (status?.hostMs ?? 0) > 60;
  const real = config?.runtime?.includes("Cloudflare-Workers");
  const host = shed > all / 100 ? `This computer is the bottleneck: it dropped ${fmt(shed)} of ${fmt(all)} requests itself, so do not trust these numbers.` : shed ? `This computer was briefly too busy and dropped ${fmt(shed)} of ${fmt(all)} requests itself.` : slow ? `This computer is struggling (${Math.round(status!.hostMs!)} ms to answer an empty request), so waits are inflated.` : "";
  const html = !config
    ? "<p><b>Backend offline.</b> Run <code>npm run showcase</code> in demo/.</p>"
    : !real
      ? "<p><b>This is the mock backend.</b> Every number on this screen is simulated. Run <code>npm run showcase</code> for the real one.</p>"
      : `<p><b class="r">Real</b> every request, refusal and ticket: a Cloudflare Worker with Durable Objects, running locally on workerd.</p>
         <p><b class="m">Modelled</b> one object answers ${fmt(cap())}/s, for both sides (a real one manages about 1,000/s, scaled down to fit one computer). Distance is added delay, e.g. ${config.rttMs ?? 150} ms US East to Asia and back. ${config.durable ? "The elastic side also saves every sale to disk." : "Both sides keep the sale in memory."}</p>
         ${host ? `<p class="warn">${host}</p>` : ""}`;
  const el = $("#honest");
  if (el.dataset.html !== html) el.innerHTML = el.dataset.html = html;
}

// ------------------------------------------------------------------ story

const steps = $("#steps");
steps.innerHTML = BEATS.map((b) => `<li>${b.name}</li>`).join("");
const setHTML = (el: HTMLElement, html: string) => {
  if (el.dataset.html === html) return false;
  el.innerHTML = el.dataset.html = html;
  return true;
};
function caption(title: string, html: string) {
  if (setHTML($("#cap-title"), title)) {
    const c = $("#caption");
    c.classList.remove("in");
    void c.offsetWidth;
    c.classList.add("in");
  }
  setHTML($("#cap-text"), html);
}
const story = new Story(panes, cap, {
  caption,
  step: (i) => [...steps.children].forEach((li, j) => (li.className = j < i ? "past" : j === i ? "now" : "")),
  finish: (r) => {
    playLabel();
    caption("Sold out, and every ticket accounted for", "Play it again, or switch to “Break it yourself” and try to make it sell a ticket twice.");
    showScorecard(r.audits, true);
  },
  stopped: (reason) => {
    playLabel();
    [...steps.children].forEach((li) => (li.className = ""));
    if (reason) caption("Something went wrong", reason);
    else intro();
  },
});
const play = $<HTMLButtonElement>("#play");
function playLabel() {
  play.textContent = story.playing ? "Stop" : "Play the story";
  play.classList.toggle("primary", !story.playing);
}
function intro() {
  caption("What happens when everyone wants the same thing at once?", `${fmt(TICKETS)} tickets, one crowd, two ways to run the sale. Press play and watch for a minute and a half.`);
}
play.addEventListener("click", () => {
  $("#overlay").hidden = true;
  if (story.playing) story.stop();
  else {
    setMode("story");
    barScale = CROWD * 1.2;
    void story.play();
  }
  playLabel();
});

function setMode(m: "story" | "explore") {
  if (m === "explore" && story.playing) story.stop();
  document.body.dataset.mode = m;
  document.querySelectorAll<HTMLElement>("[data-mode-btn]").forEach((b) => b.classList.toggle("on", b.dataset.modeBtn === m));
  playLabel();
}
document.querySelectorAll<HTMLElement>("[data-mode-btn]").forEach((b) => b.addEventListener("click", () => setMode(b.dataset.modeBtn as "story" | "explore")));

// ------------------------------------------------------------------ break it yourself

const regionButtons = (host: string, attr: string) => ($(host).innerHTML = REGIONS.map((r) => `<button data-${attr}="${r}">${REGION_LABEL[r]}</button>`).join(""));
regionButtons("#crowdto", "crowd");
regionButtons("#leaderto", "leader");

/** Run an action, and say in plain words what happened. */
async function act(btn: HTMLElement, doing: string, f: () => Promise<unknown>, after: () => string = () => "") {
  notice = doing;
  btn.classList.add("pending");
  renderControls();
  try {
    await f();
    notice = after();
  } catch (e) {
    notice = `That did not work: ${(e as Error).message}`;
  }
  btn.classList.remove("pending");
  void poll();
}
const click = (sel: string, f: (b: HTMLElement) => void) => document.querySelectorAll<HTMLElement>(sel).forEach((b) => b.addEventListener("click", () => f(b)));

click("[data-scenario]", (b) => {
  const s = b.dataset.scenario!;
  const fresh = s === "sellout" || MODES.some((m) => (panes[m].stats?.remaining ?? 0) <= 0);
  void act(b, "Starting the crowd.", () => load.start(s, fresh || s === "live" ? TICKETS : undefined, s === "live" ? { rate: 200 } : undefined));
});
click("#stop", (b) => void act(b, "", () => load.stop()));
click("[data-crowd]", (b) => void act(b, "", () => load.drive({ weights: crowdIn(b.dataset.crowd as Region, 0.7), easeS: 1 }), () => `70% of the crowd is now in ${REGION_LABEL[b.dataset.crowd as Region]}.`));
click("[data-leader]", (b) => {
  const to = b.dataset.leader as Region;
  void act(b, `Forcing the leader to ${REGION_LABEL[to]} in the middle of the sale.`, () => api.moveLeader(to), () => `Leader forced to ${REGION_LABEL[to]}. If the buyers are elsewhere, it will move back by itself after a few seconds.`);
});
click("#surge", (b) => void act(b, "", () => load.drive({ rate: Math.min(600, (status?.frame?.rate ?? 100) * 2), easeS: 1 }), () => "Crowd doubled (up to 600 requests/s, to stay inside what this computer can host)."));
click("#addtickets", (b) =>
  void act(b, "Adding 500 tickets to both sides.", async () => {
    const r = await Promise.allSettled(MODES.map((m) => api.addTickets(m, 500)));
    const bad = r.filter((x) => x.status === "rejected").length;
    if (bad === 2) throw new Error("both sides refused");
    notice = r[0]!.status === "rejected" ? "The elastic object added 500 tickets. The Durable Object was too busy to accept them." : r[1]!.status === "rejected" ? "The Durable Object added 500 tickets. The elastic object refused." : "500 more tickets on both sides.";
  }, () => notice),
);
click("#audit", (b) =>
  void act(b, "Counting.", async () => {
    await load.stop();
    await new Promise((r) => setTimeout(r, 1200)); // let requests in flight finish
    const [plain, elastic] = await Promise.all(MODES.map((m) => api.audit(m)));
    await poll();
    showScorecard({ plain: plain!, elastic: elastic! }, false);
  }),
);

function renderControls() {
  const on = load.online;
  document.querySelectorAll<HTMLButtonElement>("[data-scenario], #stop, #audit").forEach((b) => (b.disabled = !on));
  document.querySelectorAll<HTMLButtonElement>("[data-crowd], #surge").forEach((b) => (b.disabled = !on || !status?.running));
  document.querySelectorAll<HTMLElement>("[data-scenario]").forEach((b) => b.classList.toggle("on", !!status?.running && status.scenario === b.dataset.scenario));
  const leader = panes.elastic.stats?.leaderRegion;
  document.querySelectorAll<HTMLButtonElement>("[data-leader]").forEach((b) => {
    b.classList.toggle("on", b.dataset.leader === leader);
    b.disabled = !leader || b.dataset.leader === leader;
  });
  const base = !on ? "The load generator is offline. Run npm run showcase in demo/." : status?.running ? `Sending ${fmt(status.frame?.rate ?? 0)} requests/s to each side.` : "No crowd right now. Start one, then try to break the sale.";
  $("#ctl-status").textContent = notice ? `${base} ${notice}` : base;
}

// ------------------------------------------------------------------ scorecard

function showScorecard(a: Record<Mode, Audit>, fromStory: boolean) {
  const p = panes.plain, e = panes.elastic;
  const total = (m: Mode) => panes[m].stats?.total ?? a[m].sold + (panes[m].stats?.remaining ?? 0);
  const served = (x: Pane) => {
    const t = x.client?.totals;
    const reached = t ? t.ok + t.err - t.hostShed : 0;
    return t && reached ? (100 * t.ok) / reached : 0;
  };
  const clean = MODES.every((m) => a[m].ok && a[m].sold <= total(m) && (panes[m].client?.receipts.duplicates ?? 0) === 0);
  const complete = a.elastic.sold === total("elastic") && a.elastic.uniqueBuyers === a.elastic.sold;
  const head = !clean
    ? "The audit found a problem"
    : complete
      ? `${fmt(total("elastic"))} tickets. ${fmt(a.elastic.uniqueBuyers)} buyers. 0 oversold.`
      : `${fmt(a.elastic.sold)} sold, ${fmt(a.elastic.uniqueBuyers)} buyers, 0 oversold.`;
  const row = (label: string, f: (m: Mode) => string, cls = "") => `<tr class="${cls}"><th scope="row">${label}</th><td>${f("plain")}</td><td>${f("elastic")}</td></tr>`;
  const num = (v: number, bad: boolean) => `<span class="${bad ? "bad" : "good"}">${fmt(v)}</span>`;
  // Tickets the load generator was handed. After "Stop" this covers only the last run, so show it only for a full sale.
  const rc = (m: Mode) => panes[m].client?.receipts.unique ?? 0;
  const matches = MODES.every((m) => rc(m) === a[m].sold);
  $("#reveal").innerHTML = `
    <button class="close" aria-label="Close">×</button>
    <h2>${head}</h2>
    <table>
      <thead><tr><td></td><th scope="col">Durable Object</th><th scope="col">Elastic object</th></tr></thead>
      <tbody>
        ${row("tickets sold", (m) => `${fmt(a[m].sold)} <small>of ${fmt(total(m))}</small>`)}
        ${row("different buyers", (m) => fmt(a[m].uniqueBuyers))}
        ${row("same ticket sold twice", (m) => num(a[m].duplicateTickets, a[m].duplicateTickets > 0))}
        ${row("sold beyond the stock", (m) => num(a[m].oversold, a[m].oversold > 0))}
        ${row("requests answered", (m) => `${served(panes[m]).toFixed(served(panes[m]) > 99.9 || served(panes[m]) < 90 ? 0 : 1)}%`, "sep")}
        ${row("requests refused", (m) => fmt((panes[m].client?.totals.err ?? 0) - hostShed(m)))}
        ${MODES.some(hostShed) ? row("dropped by this computer", (m) => fmt(hostShed(m))) : ""}
        ${row("typical wait", (m) => `${fmt(panes[m].client?.totals.p50Ms ?? 0)} ms`)}
      </tbody>
    </table>
    <p>${clean ? `Both are correct. ${served(e) > served(p) + 5 ? "Only one of them kept up with the crowd." : ""}` : "This should never happen. Please report how you got here."}
    ${fromStory && matches ? `Counted twice: by each backend, and from the ${fmt(rc("elastic") + rc("plain"))} ticket numbers the buyers received.` : ""}</p>`;
  $("#overlay").hidden = false;
}
$("#overlay").addEventListener("click", (ev) => {
  const t = ev.target as HTMLElement;
  if (t === ev.currentTarget || t.closest(".close")) $("#overlay").hidden = true;
});
document.addEventListener("keydown", (ev) => ev.key === "Escape" && ($("#overlay").hidden = true));

intro();
void poll();
setInterval(poll, 500);
