/**
 * The measurement run. It talks to deployed Workers or to the local stand-in
 * through `target`, and returns one JSON document. It creates nothing outside
 * the Workers it is given, and stops itself when a condition in STOP is met.
 *
 * target: { label, local, main: url, gens: { region: url }, token, redeploy(build) }
 */
import { setTimeout as sleep } from "node:timers/promises";
import { honoured, hintOf } from "./colos.mjs";
import { count, merge, pct, quantile } from "./hist.mjs";
import { REGIONS, STOP } from "./stages.mjs";

class Stop extends Error {}
const say = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

export async function runLab(stageName, stage, target) {
  const tag = Date.now().toString(36);
  const out = { label: target.label, local: target.local, stage: stageName, startedAt: new Date().toISOString(), stage_config: stage, steps: {}, checks: [], stopped: null };
  const deadline = Date.now() + stage.armMinutes * 60_000 - 60_000;
  let calls = 0;
  /** Calls that one generator request may have open. Six until the platform has shown that more do not queue. */
  let defaultLanes = 6;
  /** Two sales and a budget are checked at the end against what callers were told. */
  const told = {};

  /** A lost connection to the lab is retried for reads of its state, never for load. */
  async function post(base, path, body = {}, { tries = 1, ms = 60_000 } = {}) {
    for (let i = 1; ; i++) {
      calls++;
      try {
        const r = await fetch(base + path, { method: "POST", headers: { authorization: `Bearer ${target.token}`, "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(ms) });
        const text = await r.text();
        let v;
        try { v = JSON.parse(text); } catch { v = { error: text.slice(0, 200) }; }
        if (!r.ok) throw Object.assign(new Error(`${path}: ${r.status} ${v.error ?? ""}`), { status: r.status });
        return v;
      } catch (e) {
        if (i >= tries) throw e;
        await sleep(1000 * i);
      }
    }
  }
  const main = (path, body, o) => post(target.main, path, body, o);
  const check = (name, ok, detail = "") => {
    out.checks.push({ name, ok, detail: String(detail) });
    say(ok ? "  ok  " : "  FAIL", name, detail);
    return ok;
  };
  const inTime = () => {
    if (Date.now() > deadline) throw new Stop("out of time");
  };
  async function step(name, f) {
    inTime();
    say(`== ${name}`);
    const t = Date.now();
    const value = await f();
    out.steps[name] = { ...value, tookMs: Date.now() - t };
  }

  /** Run load from `regions` for `seconds`, in requests of at most 25 s each. */
  async function load(p) {
    const { kind, id, regions = REGIONS, seconds, rate, mix, lanes = defaultLanes, keyed, trace, parallel = 1 } = p;
    const parts = [];
    let lost = 0;
    const lossExamples = [];
    await Promise.all(regions.flatMap((region) => Array.from({ length: parallel }, async (_, k) => {
      for (let done = 0, n = 0; done < seconds; n++) {
        inTime();
        const s = Math.min(25, seconds - done);
        done += s;
        try {
          parts.push(await post(target.gens[region], "/gen", { kind, id, region, mix, rate: rate / parallel, seconds: s, lanes, keyed, trace, tag: `${tag}-${id}-${region}-${k}-${n}-${parts.length}` }, { ms: (s + 60) * 1000 }));
        } catch (e) {
          lost++;
          lossExamples.push(String(e.message ?? e).replace(/https?:\/\/\S+/g, "<url>").slice(0, 200));
          await sleep(500);
        }
      }
    })));
    const t = (told[`${kind}/${id}`] ??= { kind, id, tickets: [], unknownBuys: 0, spent: 0, unknownSpend: 0, acked: { join: 0, note: 0, minted: 0 }, unknown: { join: 0, note: 0, minted: 0 }, lost: 0 });
    t.lost += lost;
    for (const r of parts) {
      t.tickets.push(...r.tickets);
      for (const k of ["unknownBuys", "spent", "unknownSpend"]) t[k] += r[k];
      for (const k of ["join", "note", "minted"]) { t.acked[k] += r.acked[k]; t.unknown[k] += r.unknown[k]; }
    }
    return summary(parts, lost, lossExamples);
  }

  function summary(parts, lost, lossExamples) {
    const byRegion = {};
    for (const region of new Set(parts.map((r) => r.region))) {
      const mine = parts.filter((r) => r.region === region);
      byRegion[region] = Object.fromEntries([...new Set(mine.flatMap((r) => Object.keys(r.ops)))].map((op) => {
        const service = merge(mine.map((r) => r.ops[op]?.service));
        const response = merge(mine.map((r) => r.ops[op]?.response));
        return [op, { ok: count(service), refused: mine.reduce((n, r) => n + (r.ops[op]?.refused ?? 0), 0), p50: pct(service, 0.5), p99: pct(service, 0.99), responseP50: pct(response, 0.5), responseP99: pct(response, 0.99) }];
      }));
    }
    const errors = merge(parts.map((r) => r.errors));
    const sent = parts.reduce((n, r) => n + r.sent, 0);
    const planned = parts.reduce((n, r) => n + r.planned, 0);
    const failed = count(errors);
    const span = parts.length ? Math.max(...parts.map((r) => r.start + r.ms)) - Math.min(...parts.map((r) => r.start)) : 0;
    return { planned, sent, ok: sent - failed, okPerSec: span ? ((sent - failed) * 1000) / span : 0, errors, examples: [...new Set(parts.flatMap((r) => r.examples))].slice(0, 8), generatorRequestsLost: lost, lossExamples: lossExamples.slice(0, 5), stoppedByGuard: [...new Set(parts.map((r) => r.stopped).filter(Boolean))], byRegion, traces: parts.filter((r) => r.trace).map((r) => r.trace) };
  }

  /** A step that fails too often is not measuring what it says: stop spending. */
  function healthy(name, l, injected = false) {
    // A method that the old build does not have is expected during a deploy.
    const failed = Object.entries(l.errors).reduce((n, [k, v]) => n + (k.startsWith("note:unknown_op") ? 0 : v), 0);
    const share = l.sent ? failed / l.sent : 1;
    const limit = injected ? STOP.errorShareInjected : STOP.errorShare;
    if (!check(`${name}: at most ${limit * 100}% of calls failed`, share <= limit, `${failed} of ${l.sent} ${JSON.stringify(l.errors)}`)) throw new Stop(`${name}: too many errors`);
    if (l.stoppedByGuard.length) throw new Stop(`${name}: ${l.stoppedByGuard.join('; ')}`);
    if (!target.local && l.sent < STOP.sentShare * l.planned) check(`${name}: the generators kept up`, false, `${l.sent} of ${l.planned} calls sent`);
    delete l.traces;
    return l;
  }

  async function topology(kind, id) {
    const t = await main("/admin/topology", { kind, id }, { tries: 4 });
    for (const n of t.nodes) n.hint = hintOf(n.colo);
    return t;
  }

  /** What callers were told against what the object says. A lost generator answer hides acknowledgements, so then only one side is checked. */
  async function verify(name, kind, id) {
    let a;
    for (let i = 0; i < 6; i++) {
      a = await main("/admin/audit", { kind, id }, { tries: 3, ms: 90_000 });
      if (a?.consistent) break;
      await sleep(3000);
    }
    const t = told[`${kind}/${id}`];
    check(`${name}: the audit is consistent`, a.consistent, [...(a.missing ?? []), ...(a.problems ?? [])].join("; "));
    check(`${name}: pool + shares + taken == issued`, a.conserved, `${a.pool} + ${a.held} + ${a.taken} = ${a.minted}`);
    const within = (what, got, acked, unknown) => check(`${name}: ${what}`, got >= acked && (t.lost > 0 || got <= acked + unknown), `${got} in the object, ${acked} acknowledged, ${unknown} unknown${t.lost ? `, ${t.lost} generator answers lost` : ""}`);
    if (kind === "sale") {
      const sold = new Set(a.tickets);
      check(`${name}: no ticket was sold twice`, sold.size === a.tickets.length && new Set(t.tickets).size === t.tickets.length, `${a.tickets.length} sold, ${sold.size} different`);
      check(`${name}: nothing was oversold`, a.tickets.length <= a.released && a.taken === a.tickets.length, `${a.tickets.length} of ${a.released}`);
      const missing = t.tickets.filter((x) => !sold.has(x)).length;
      check(`${name}: every acknowledged purchase is there`, missing === 0, `${missing} of ${t.tickets.length} missing`);
      within("purchases", a.tickets.length, t.tickets.length, t.unknownBuys);
      within("joins", a.joined, t.acked.join, t.unknown.join);
      if (t.acked.note) within("writes to the field that v2 added", a.notes ?? 0, t.acked.note, t.unknown.note);
      const { tickets, ...rest } = a;
      return { ...rest, sold: tickets.length };
    }
    within("cents spent", a.spent, t.spent, t.unknownSpend);
    check(`${name}: books and state agree`, a.taken === a.spent, `${a.taken} taken, ${a.spent} recorded`);
    return a;
  }

  try {
    await main("/admin/arm", { minutes: stage.armMinutes, ops: stage.maxOps }, { tries: 5 });

    await step("placement", async () => {
      const generators = Object.fromEntries(await Promise.all(REGIONS.map(async (r) => {
        const w = await post(target.gens[r], "/where", {}, { tries: 10 });
        return [r, { colo: w.colo, hint: hintOf(w.colo), ingress: target.local ? "local" : w.ingress, honoured: honoured(r, w.colo) }];
      })));
      const objects = Object.fromEntries((await main("/probe/where", {}, { tries: 3 })).map((o) => [o.region, { colo: o.colo, hint: hintOf(o.colo), honoured: honoured(o.region, o.colo) }]));
      if (!target.local) {
        for (const r of REGIONS) check(`the ${r} generator runs in its region`, generators[r].honoured !== false, generators[r].colo);
        if (REGIONS.filter((r) => generators[r].honoured === false).length > 2) throw new Stop("most generators are not where they should be: the run would measure one place");
      }
      return { generators, objects };
    });

    await step("fanout", async () => {
      const f = await main("/probe/fanout");
      // Behind a limit of six, 24 naps cannot take less than four in a row.
      const queues = f.ms >= 3.8 * f.napMs;
      if (!queues) defaultLanes = 30;
      return { ...f, queues, lanesUsed: defaultLanes };
    });

    await step("rtt", async () => {
      const slim = (m) => Object.fromEntries(Object.entries(m).map(([r, s]) => [r, { p50: quantile(s.ms, 0.5), min: Math.min(...s.ms), p99: quantile(s.ms, 0.99), mean: s.meanMs, n: s.ms.length }]));
      const fromWorker = {}, fromObject = {};
      for (const r of REGIONS) { // one at a time, so that they do not disturb each other
        fromWorker[r] = slim(await post(target.gens[r], "/probe/rtt", { n: stage.probes.rtt }));
        fromObject[r] = slim(await main("/probe/matrix", { region: r, n: stage.probes.rtt }));
      }
      return { fromWorker, fromObject };
    });

    await step("commits", async () => {
      const r = {};
      for (const region of REGIONS) for (const bytes of [300, 20_000]) {
        const s = await main("/probe/commits", { region, n: stage.probes.commits, bytes });
        (r[region] ??= {})[bytes] = { p50: quantile(s.ms, 0.5), p90: quantile(s.ms, 0.9), p99: quantile(s.ms, 0.99), mean: s.meanMs, n: s.ms.length };
      }
      return { byRegion: r };
    });

    const sale = `sale-${tag}`;
    const s = stage.sale;
    await main("/admin/create", { kind: "sale", id: sale, params: { tickets: s.tickets } });

    await step("sale: warm-up and steady load", async () => {
      const spawn = await load({ kind: "sale", id: sale, seconds: 10, rate: s.rate, mix: s.mix });
      const steady = await load({ kind: "sale", id: sale, seconds: Math.round(s.seconds / 3), rate: s.rate, mix: s.mix });
      healthy("warm-up", spawn, true);
      return { warmUp: spawn, load: healthy("steady load", steady), topology: await topology("sale", sale) };
    });

    await step("sale: leader moves under load", async () => {
      const moves = [];
      const seconds = Math.max(15 * s.moves.length + 5, Math.round(s.seconds / 3));
      const background = load({ kind: "sale", id: sale, seconds, rate: s.rate, mix: s.mix });
      background.catch(() => {});
      for (const to of s.moves) {
        const before = (await topology("sale", sale)).leader;
        // A steady stream of exclusive calls. The leader's pause is the longest silence in it.
        const stream = load({ kind: "sale", id: sale, regions: ["us-east"], seconds: 10, rate: 20, mix: { addTickets: 1 }, trace: true });
        stream.catch(() => {});
        await sleep(3500);
        const t = Date.now();
        let error = null, after = null;
        try { after = (await main("/admin/move", { kind: "sale", id: sale, region: to })).leader.name; } catch (e) { error = e.message; }
        const callMs = Date.now() - t;
        const l = await stream;
        const ends = l.traces.flat().sort((a, b) => a - b);
        const gaps = ends.slice(1).map((x, i) => x - ends[i]);
        // Our clock is not the generator's: look at the whole stream, not at one moment of it.
        moves.push({ to, from: before, after, moved: after !== null && after !== before, callMs, error, longestSilenceMs: gaps.length ? Math.max(...gaps) : null, medianGapMs: quantile(gaps, 0.5), exclusive: l.byRegion["us-east"]?.addTickets, errors: l.errors });
        say(`  leader to ${to}: silence ${moves.at(-1).longestSilenceMs} ms`);
        await sleep(target.local ? 500 : 3000);
      }
      const l = healthy("load during moves", await background, true);
      check("leader moves: at least one took place", moves.some((m) => m.moved));
      return { moves, load: l, topology: await topology("sale", sale) };
    });

    if (stage.skew) await step("sale: deploy of v2 under load", async () => {
      const seconds = target.local ? 10 : 150;
      const builds = [];
      const t0 = Date.now();
      // Locally the deploy restarts the one process that also hosts the generators, so load starts after it.
      const mix = { ...s.mix, note: 15 };
      let deploy = null;
      if (target.local) await target.redeploy("v2");
      const l = load({ kind: "sale", id: sale, seconds, rate: s.rate, mix, keyed: false });
      l.catch(() => {});
      if (!target.local) {
        await sleep(5000);
        const t = Date.now();
        await target.redeploy("v2");
        deploy = { ms: Date.now() - t };
      }
      while (Date.now() - t0 < seconds * 1000 - 5000) {
        try {
          const t = await topology("sale", sale);
          builds.push({ atMs: Date.now() - t0, builds: t.nodes.map((n) => `${n.region}${n.name === t.leader ? "*" : ""}:${n.build}`) });
        } catch (e) { builds.push({ atMs: Date.now() - t0, error: e.message }); }
        await sleep(target.local ? 3000 : 8000);
      }
      const r = healthy("load during the deploy", await l, true);
      check("deploy: mixed versions were seen", target.local || builds.some((b) => new Set(b.builds?.map((x) => x.split(":")[1])).size > 1), target.local ? "not possible locally: one process restarts whole" : "");
      check("deploy: the new method works in the end", (told[`sale/${sale}`].acked.note ?? 0) > 0, `${told[`sale/${sale}`].acked.note} writes`);
      return { deploy, builds, load: r };
    });

    if (stage.crashes) await step("sale: crashes under load", async () => {
      const l = load({ kind: "sale", id: sale, seconds: stage.crashes * 2 + 5, rate: s.rate, mix: s.mix });
      l.catch(() => {});
      const crashed = [];
      for (let i = 0; i < stage.crashes; i++) {
        await sleep(2000);
        try {
          const t = await topology("sale", sale);
          const n = t.nodes[i % t.nodes.length];
          await main("/admin/crash", { kind: "sale", id: sale, node: n.name });
          crashed.push(n.name === t.leader ? `${n.region} (leader)` : n.region);
        } catch (e) { crashed.push(`failed: ${e.message}`); }
      }
      return { crashed, load: healthy("load during crashes", await l, true) };
    });

    await step("sale: audit", async () => {
      await sleep(3000);
      return { audit: await verify("sale", "sale", sale), storage: (await main("/admin/stats", { kind: "sale", id: sale })).storage };
    });

    await step("sell-out", async () => {
      const id = `out-${tag}`;
      await main("/admin/create", { kind: "sale", id, params: { tickets: stage.sellOut.tickets } });
      const l = healthy("sell-out", await load({ kind: "sale", id, seconds: stage.sellOut.seconds, rate: stage.sellOut.rate, mix: { buy: 1 } }));
      const audit = await verify("sell-out", "sale", id);
      check("sell-out: every ticket was sold", audit.sold === stage.sellOut.tickets, `${audit.sold} of ${stage.sellOut.tickets}`);
      await main("/admin/destroy", { kind: "sale", id });
      return { load: l, audit };
    });

    await step("budget", async () => {
      const id = `budget-${tag}`;
      await main("/admin/create", { kind: "budget", id, params: { cents: stage.budget.cents } });
      const l = healthy("budget", await load({ kind: "budget", id, seconds: stage.budget.seconds, rate: stage.budget.rate, keyed: true, mix: { spend: 90, left: 9, refill: 1 } }));
      const audit = await verify("budget", "budget", id);
      await main("/admin/destroy", { kind: "budget", id });
      return { load: l, audit };
    });

    await step("idle and cold start", async () => {
      const ids = Array.from({ length: stage.cold.objects }, (_, i) => `cold-${tag}-${i}`);
      const rows = [];
      for (const id of ids) {
        const t = Date.now();
        await main("/admin/create", { kind: "budget", id, params: { cents: 1000 } });
        const createMs = Date.now() - t;
        const first = (await post(target.gens.eu, "/call", { kind: "budget", id, region: "eu", op: "spend", args: { cents: 1 } })).ms;
        rows.push({ createMs, firstCallMs: first, before: (await topology("budget", id)).nodes[0] });
      }
      say(`  ${ids.length} objects left alone for ${stage.cold.idleSeconds} s`);
      await sleep(stage.cold.idleSeconds * 1000);
      for (const [i, id] of ids.entries()) {
        const call = async () => (await post(target.gens.eu, "/call", { kind: "budget", id, region: "eu", op: "spend", args: { cents: 1 } })).ms;
        rows[i].afterIdleMs = await call();
        rows[i].warmMs = await call();
        const after = (await topology("budget", id)).nodes[0];
        rows[i].slept = after.instance !== rows[i].before.instance;
        rows[i].alarmHeldBeforeIdle = rows[i].before.alarm;
        rows[i].colo = after.colo;
        delete rows[i].before;
      }
      const slept = rows.filter((r) => r.slept).length;
      check("idle objects left memory", slept === rows.length, `${slept} of ${rows.length}`);
      return { idleSeconds: stage.cold.idleSeconds, objects: rows };
    });

    if (stage.ceiling) await step("ceiling of one object", async () => {
      const rows = [];
      const plain = `plain-${tag}`, one = `one-${tag}`;
      await main("/admin/create", { kind: "plain", id: plain });
      await main("/admin/create", { kind: "sale", id: one, params: { tickets: 0 } });
      const what = [["plain, no write", "plain", plain, "echo"], ["plain, one write", "plain", plain, "bump"], ["elastic read", "sale", one, "stock"], ["elastic merge", "sale", one, "join"], ["elastic exclusive", "sale", one, "addTickets"]];
      for (const [name, kind, id, op] of what) for (const rate of stage.ceiling.rates) {
        const parallel = Math.ceil(rate / 250);
        const l = await load({ kind, id, regions: ["us-east"], seconds: stage.ceiling.seconds, rate, parallel, mix: { [op]: 1 } });
        const x = l.byRegion["us-east"]?.[op];
        rows.push({ name, offered: rate, okPerSec: l.okPerSec, sentShare: l.sent / l.planned, p50: x?.p50, responseP50: x?.responseP50, responseP99: x?.responseP99, errors: l.errors, lost: l.generatorRequestsLost });
        say(`  ${name} at ${rate}/s: ${Math.round(l.okPerSec)}/s ok`);
        if (l.stoppedByGuard.length) throw new Stop(`ceiling: ${l.stoppedByGuard.join("; ")}`);
        if (l.okPerSec < rate * 0.5) break; // past the ceiling: more load only costs money
      }
      check("ceiling: the elastic object is consistent after overload", (await main("/admin/audit", { kind: "sale", id: one }, { tries: 3 })).conserved);
      return { rows, topology: await topology("sale", one) };
    });

    await step("kill switch", async () => {
      const l = post(target.gens["us-east"], "/gen", { kind: "sale", id: sale, region: "us-east", mix: { stock: 1 }, rate: 10, seconds: 20, tag: "kill" });
      l.catch(() => {});
      await sleep(4000);
      const t = Date.now();
      const killed = await main("/admin/kill");
      const killMs = Date.now() - t;
      const g = await l;
      const st = await main("/admin/status");
      check("kill switch: the generator stopped", g.stopped !== null && g.ms < 12_000, `after ${g.ms} ms of 20 s`);
      check("kill switch: every object is destroyed", killed.failed.length === 0 && st.objects.length === 0, `${killed.destroyed} destroyed ${killed.failed.join("; ")}`);
      const refused = await main("/call", { kind: "sale", id: sale, region: "eu", op: "stock" }).then(() => false, () => true);
      check("kill switch: calls are refused", refused && !st.armed);
      return { killMs, generatorRanMs: g.ms, destroyed: killed.destroyed };
    });
  } catch (e) {
    out.stopped = String(e.message ?? e).replace(/https?:\/\/\S+/g, "<url>");
    say("STOPPED:", out.stopped);
  } finally {
    // Whatever happened: disarm, and leave no object behind.
    for (let i = 0; i < 3; i++) {
      const k = await main("/admin/kill", {}, { tries: 3 }).catch((e) => ({ failed: [e.message] }));
      if (!k.failed.length) break;
      say("  kill:", k.failed.join("; "));
      await sleep(3000);
    }
  }
  out.minutes = (Date.now() - Date.parse(out.startedAt)) / 60_000;
  out.driverRequests = calls;
  out.ok = !out.stopped && out.checks.every((c) => c.ok);
  return out;
}
