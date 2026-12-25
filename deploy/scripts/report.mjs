/** Turns a result into the tables that the docs need. `node deploy/scripts/report.mjs result.json` prints them again. */
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { DEFAULT_RTT_MS } from "../../runtime/src/core/regions.ts";
import { REGIONS } from "./stages.mjs";

const ms = (x) => (x === null || x === undefined ? "–" : x < 1 ? "<1" : x < 10 ? x.toFixed(1) : Math.round(x).toString());
const table = (head, rows) => [head, head.map(() => "---"), ...rows].map((r) => `| ${r.join(" | ")} |`).join("\n");
const assumed = (a, b) => (a === b ? 2 : (DEFAULT_RTT_MS[`${a}|${b}`] ?? DEFAULT_RTT_MS[`${b}|${a}`]));
const errors = (e) => Object.entries(e).map(([k, n]) => `${k} ×${n}`).join(", ") || "none";
const calls = (l) => table(["caller in", "method", "ok", "service p50 / p99 ms", "response p50 / p99 ms"], Object.entries(l.byRegion).flatMap(([r, ops]) => Object.entries(ops).map(([op, x]) => [r, `\`${op}\``, x.ok, `${ms(x.p50)} / ${ms(x.p99)}`, `${ms(x.responseP50)} / ${ms(x.responseP99)}`])));
const nodes = (t) => table(["node", "asked for", "is in", "which is"], t.nodes.map((n) => [n.name === t.leader ? "leader" : "copy", n.region, n.colo ?? "?", n.hint]));

export function report(r) {
  const s = r.steps;
  const out = [`# Lab run: ${r.stage}`, `**${r.label}.**`, `${r.startedAt}, ${r.minutes.toFixed(1)} minutes. Commit \`${r.code?.commit ?? "?"}\`${r.code?.changed.length ? " with uncommitted changes" : ""}. ${r.ok ? "Every check passed." : `**Not passed.** ${r.stopped ? `Stopped: ${r.stopped}` : ""}`}`];
  const add = (title, ...body) => out.push(`## ${title}`, ...body);
  if (s.placement) add("Where things landed",
    table(["region", "generator is in", "as asked", "object is in", "as asked"], REGIONS.map((x) => {
      const [g, o] = [s.placement.generators[x], s.placement.objects[x]];
      const yes = (v) => (v === null ? "cannot tell" : v ? "yes" : "**no**");
      return [x, `${g.colo} (${g.hint})`, yes(g.honoured), `${o.colo} (${o.hint})`, yes(o.honoured)];
    })));
  if (s.fanout) add("Connection limit", `${s.fanout.calls} calls of ${s.fanout.napMs} ms each, sent together from one request, took ${s.fanout.ms} ms: ${!s.fanout.queues ? "calls to Durable Objects do not queue behind the limit of six connections" : "calls to Durable Objects queue, or this host was too busy to tell"}. The generators then used ${s.fanout.lanesUsed} lanes.`);
  if (s.rtt) for (const [title, m] of [["Round trip, Worker to object", s.rtt.fromWorker], ["Round trip, object to object", s.rtt.fromObject]])
    add(title, "p50 in ms, and in brackets what `runtime/src/core/regions.ts` assumes. Rows call, columns answer.", table(["from \\ to", ...REGIONS], REGIONS.map((a) => [a, ...REGIONS.map((b) => `${ms(m[a][b].p50)} (${assumed(a, b)})`)])));
  if (s.commits) add("Storage commit", "`put` then `sync()`, one at a time. The durability numbers assume 2 ms.", table(["region", "300 bytes: mean / p50 / p99 ms", "20 kB: mean / p50 / p99 ms"], REGIONS.map((x) => [x, ...[300, 20000].map((b) => { const c = s.commits.byRegion[x][b]; return `${ms(c.mean)} / ${ms(c.p50)} / ${ms(c.p99)}`; })])));
  const st = s["sale: warm-up and steady load"];
  if (st) add("Ticket sale, steady load", `${Math.round(st.load.okPerSec)} calls/s succeeded. Errors: ${errors(st.load.errors)}. In the 10 s before that, while the first copies started: ${st.warmUp.ok} of ${st.warmUp.sent} calls, errors: ${errors(st.warmUp.errors)}.`, calls(st.load), nodes(st.topology));
  const mv = s["sale: leader moves under load"];
  if (mv) add("Leader moves", "Longest silence in a stream of 20 exclusive calls a second from us-east. It contains the usual 50 ms between two calls. “Not moved” means that the leader was already there: the policy also moves it.", table(["to", "moved", "longest silence ms", "exclusive p50 / p99 ms", "errors in the stream"], mv.moves.map((m) => [m.to, m.moved ? "yes" : "no", ms(m.longestSilenceMs), `${ms(m.exclusive?.p50)} / ${ms(m.exclusive?.p99)}`, errors(m.errors)])), `Other load meanwhile: ${mv.load.ok} of ${mv.load.sent} calls succeeded. Errors: ${errors(mv.load.errors)}.`);
  const sk = s["sale: deploy of v2 under load"];
  if (sk) add("Deploy of new code during the sale", `${sk.load.ok} of ${sk.load.sent} calls succeeded. Errors: ${errors(sk.load.errors)}.`, table(["after s", "build of each node (* leader)"], sk.builds.map((b) => [(b.atMs / 1000).toFixed(0), b.error ?? b.builds.join(", ")])));
  const cr = s["sale: crashes under load"];
  if (cr) add("Injected crashes", `Crashed: ${cr.crashed.join(", ")}. ${cr.load.ok} of ${cr.load.sent} calls succeeded. Errors: ${errors(cr.load.errors)}.`);
  if (s["sell-out"]) add("Sell-out", `${s["sell-out"].audit.sold} sold of ${s["sell-out"].audit.released}. Errors: ${errors(s["sell-out"].load.errors)}.`, calls(s["sell-out"].load));
  if (s.budget) add("Spend budget", `Errors: ${errors(s.budget.load.errors)}.`, calls(s.budget.load));
  const co = s["idle and cold start"];
  if (co) add("Idle objects", `Left alone for ${co.idleSeconds} s, then called from eu.`, table(["object", "create ms", "first call ms", "call after idle ms", "next call ms", "had left memory"], co.objects.map((o, i) => [i + 1, ms(o.createMs), ms(o.firstCallMs), ms(o.afterIdleMs), ms(o.warmMs), o.slept ? "yes" : "**no**"])));
  const ce = s["ceiling of one object"];
  if (ce) add("Ceiling of one object", "Callers in us-east. A row with less than 100% sent is limited by the generator or by the queue in front of the object.", table(["what", "offered/s", "ok/s", "sent", "service p50 ms", "response p50 / p99 ms", "errors"], ce.rows.map((x) => [x.name, x.offered, Math.round(x.okPerSec), `${Math.round(100 * x.sentShare)}%`, ms(x.p50), `${ms(x.responseP50)} / ${ms(x.responseP99)}`, errors(x.errors)])));
  if (s["kill switch"]) add("Kill switch", `The kill took ${ms(s["kill switch"].killMs)} ms and destroyed ${s["kill switch"].destroyed} objects.`);
  add("Checks", table(["check", "result", "detail"], r.checks.map((c) => [c.name, c.ok ? "ok" : "**FAIL**", c.detail.replaceAll("|", "\\|")])));
  return out.join("\n\n") + "\n";
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) console.log(report(JSON.parse(readFileSync(process.argv[2], "utf8"))));
