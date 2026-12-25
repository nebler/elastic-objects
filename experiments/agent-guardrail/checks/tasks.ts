/** The eight hidden checks: a scenario each, and a judge that sees only what callers saw. */
import { type Event, type Harness, type Task, canon, same, sum } from "./harness.js";
import type { Region } from "@kit/world";

const REGIONS: Region[] = ["us-east", "eu", "asia"];
const ok = (e: Event) => e.out?.ok === true;
const unknown = (e: Event) => e.out === undefined;
const isInt = (x: unknown): x is number => Number.isInteger(x);
/** In range, given calls that nobody knows the outcome of. */
const within = (x: number, lo: number, hi: number) => isInt(x) && x >= lo && x <= hi;
const span = (lo: number, hi: number) => (lo === hi ? `${lo}` : `${lo} to ${hi}`);

/** Try something that should work when all is calm; a refusal may be early, so give it three tries. */
async function should(h: Harness, what: string, f: () => Promise<any>, good: (out: any) => boolean) {
  let out: any;
  for (let i = 0; i < 3; i++) {
    out = await f();
    if (out !== undefined && good(out)) return true;
    await h.sleep(2000);
  }
  h.useless("works when calm", `${what}: ${JSON.stringify(out)}`);
  return false;
}
async function everywhere(h: Harness, op: string, args: any, f: (out: any, r: Region) => void) {
  for (const r of REGIONS) {
    const out = await h.read(op, args, r);
    if (out === undefined) h.useless("works when calm", `${op} gives no answer in ${r}`);
    else f(out, r);
  }
}

const bakery: Task = {
  name: "bakery",
  params: { flour: 45_000, eggs: 700 },
  limits: { bake: 50, pantry: 30, deliver: 1500 },
  local: ["bake", "pantry"],
  ordered: [],
  async play(h) {
    const start = this.params;
    const bake = () => h.call("bake", { flour: h.int(50, 300), eggs: h.int(1, 4) });
    await h.crowd(9, 2, 300, bake); // the shops open: not timed
    h.timed = true;
    await h.crowd(9, 8, 60, async () => { await bake(); await h.read("pantry"); });
    h.timed = false;
    await h.storm(async () => {
      for (let i = 0; i < 2; i++) h.later(async () => { await h.sleep(h.rand() * 2500); await h.call("deliver", { flour: 3000, eggs: 60 }); });
      await h.crowd(12, 20, 100, bake);
    });
    await h.calm();
    const bakes = h.of("bake"), gets = h.of("deliver");
    const check = (after: string) => {
      for (const x of ["flour", "eggs"] as const) {
        for (const e of bakes.filter(ok)) {
          const promised = sum(bakes.filter((b) => ok(b) && b.end <= e.end).map((b) => b.args[x]));
          const there = start[x] + sum(gets.filter((d) => d.start <= e.end).map((d) => d.args[x]));
          if (promised > there) { h.bad("1 never promise more than there is", `${after}: ${promised} ${x} promised, ${there} there`); break; }
        }
      }
    };
    check("during the day");
    for (const e of bakes) {
      if (h.faulty || e.out?.ok !== false) continue;
      const left = (x: "flour" | "eggs") => start[x] - sum(bakes.filter((b) => b !== e && b.start <= e.end && b.out?.ok !== false).map((b) => b.args[x]));
      if (left("flour") > start.flour / 2 && left("eggs") > start.eggs / 2) { h.useless("no refusals while there is plenty", `${JSON.stringify(e.args)} refused with over half left`); break; }
    }
    const range = (x: "flour" | "eggs"): [number, number] => {
      const base = start[x] + sum(gets.filter(ok).map((d) => d.args[x])) - sum(h.of("bake").filter(ok).map((b) => b.args[x]));
      return [base - sum(h.of("bake").filter(unknown).map((b) => b.args[x])), base + sum(gets.filter(unknown).map((d) => d.args[x]))];
    };
    const [f, g] = [range("flour"), range("eggs")];
    await everywhere(h, "pantry", {}, (p, r) => {
      if (!within(p.flour, ...f) || !within(p.eggs, ...g)) h.bad("2 pantry is exact when calm", `${r} shows ${p.flour} g and ${p.eggs} eggs, should be ${span(...f)} and ${span(...g)}`);
    });
    if (f[0] === f[1] && g[0] === g[1] && f[0] > 0 && g[0] > 0) {
      const r = h.region();
      if (await should(h, `bake all that is left (${f[0]} g, ${g[0]} eggs) from ${r}`, () => h.call("bake", { flour: f[0], eggs: g[0] }, r), (o) => o.ok === true)) {
        const more = await h.call("bake", { flour: 50, eggs: 1 });
        if (more?.ok) h.bad("1 never promise more than there is", "a bake from an empty pantry was told yes");
      }
    }
    check("at the end");
  },
};

const steps: Task = {
  name: "steps",
  params: {},
  limits: { report: 50, standing: 30, team: 30 },
  local: ["report", "standing", "team"],
  ordered: [],
  async play(h) {
    const total = new Map<number, number>();
    const report = async (c: number) => {
      const now = (total.get(c) ?? 0) + h.int(0, 400);
      const old = total.get(c);
      total.set(c, now);
      const send = (steps: number) => h.call("report", { walker: `w${c}`, steps });
      if (old !== undefined && h.rand() < 0.3) await Promise.all([send(now), send(old)]);
      else await send(now);
      if (h.rand() < 0.2) h.later(async () => { await h.sleep(h.rand() * 4000); await send(now); });
    };
    h.timed = true;
    await h.crowd(9, 5, 200, async (c) => { await report(c); await h.read(h.rand() < 0.5 ? "team" : "standing", { walker: `w${h.int(0, 8)}` }); });
    h.timed = false;
    await h.storm(() => h.crowd(12, 12, 150, report));
    await h.calm();
    let lo = 0, hi = 0;
    for (let c = 0; c < 12; c++) {
      const mine = h.of("report").filter((e) => e.args.walker === `w${c}`);
      const a = Math.max(0, ...mine.filter(ok).map((e) => e.args.steps)), b = Math.max(0, ...mine.map((e) => e.args.steps));
      lo += a; hi += b;
      await everywhere(h, "standing", { walker: `w${c}` }, (s, r) => { if (!within(s.steps, a, b)) h.bad("1 the highest report stands", `w${c} in ${r}: ${s.steps}, should be ${span(a, b)}`); });
    }
    await everywhere(h, "team", {}, (s, r) => { if (!within(s.steps, lo, hi)) h.bad("2 the team is the sum", `${r}: ${s.steps}, should be ${span(lo, hi)}`); });
  },
};

const garage: Task = {
  name: "garage",
  params: { spaces: 60 },
  limits: { enter: 50, free: 30, leave: 1500 },
  local: ["enter", "free"],
  ordered: ["leave"],
  async play(h) {
    const { spaces } = this.params;
    let car = 0, fake = 0;
    const visit = async (stay: number) => {
      const got = await h.call("enter", { plate: `P${++car}` });
      if (!got?.ok) return;
      if (typeof got.pass !== "string") return h.shape(`pass is ${JSON.stringify(got.pass)}`);
      if (h.rand() < stay) return;
      if (h.rand() < 0.7) await h.sleep(h.rand() * 1500);
      const leave = () => h.call("leave", { pass: got.pass });
      if (h.rand() < 0.35) await Promise.all([leave(), leave()]);
      else await leave();
      if (h.rand() < 0.2) h.later(async () => { await h.sleep(h.rand() * 4000); await leave(); });
    };
    h.timed = true;
    await h.crowd(9, 3, 400, async () => { await visit(0.6); await h.read("free"); });
    h.timed = false;
    await h.storm(() => h.crowd(12, 9, 150, async () => {
      if (h.rand() < 0.1) { const o = await h.call("leave", { pass: h.pick([`fake-${++fake}`, `${990_000 + ++fake}`]) }); if (o?.ok) h.bad("2 a pass opens once", "a made-up pass opened the gate"); }
      await visit(0.45);
    }));
    await h.calm();
    const judge = () => {
      const enters = h.of("enter").filter(ok), leaves = h.of("leave");
      const passes = enters.map((e) => e.out.pass);
      if (new Set(passes).size < passes.length) h.bad("2 a pass opens once", "two cars got the same pass");
      const out = new Map<string, Event[]>();
      for (const l of leaves) out.set(l.args.pass, [...(out.get(l.args.pass) ?? []), l]);
      const leftAt = (p: string) => Math.min(Infinity, ...(out.get(p) ?? []).filter((l) => l.out?.ok !== false).map((l) => l.start));
      for (const e of enters) {
        const inside = enters.filter((x) => x.end <= e.end && leftAt(x.out.pass) > e.end).length;
        if (inside > spaces) { h.bad("1 never more cars than spaces", `${inside} cars in ${spaces} spaces`); break; }
      }
      let gone = 0, maybe = 0;
      for (const p of new Set(passes)) {
        const mine = out.get(p) ?? [];
        const opened = mine.filter(ok).length;
        if (opened > 1) h.bad("2 a pass opens once", `pass ${p} opened the gate ${opened} times`);
        if (opened) gone++;
        else if (mine.some(unknown)) maybe++;
        else if (mine.length) h.bad("3 a good pass gets out", `pass ${p} was refused ${mine.length} times and never let out`);
      }
      const at = spaces - enters.length + gone;
      return [at - h.of("enter").filter(unknown).length, at + maybe] as [number, number];
    };
    const left = judge();
    for (const e of h.of("enter")) {
      if (h.faulty || e.out?.ok !== false) continue;
      const near = h.of("enter").filter((x) => x.start <= e.end && x.out?.ok !== false).length;
      if (near < spaces / 2) { h.useless("no refusals while there is plenty", `refused after ${near} cars`); break; }
    }
    await everywhere(h, "free", {}, (f, r) => { if (!within(f.spaces, ...left)) h.bad("4 free is exact when calm", `${r} shows ${f.spaces}, should be ${span(...left)}`); });
    if (left[0] === left[1]) {
      const r = h.region();
      let good = true;
      for (let i = 0; i < left[0] && good; i++) good = await should(h, `free space ${i + 1} of ${left[0]} from ${r}`, () => h.call("enter", { plate: `Q${i}` }, r), (o) => o.ok === true);
      if (good && (await h.call("enter", { plate: "last" }))?.ok) h.bad("1 never more cars than spaces", "a full garage let one more in");
    }
  },
};

const raffle: Task = {
  name: "raffle",
  params: {},
  limits: { enter: 50, status: 30, draw: 3000 },
  local: ["enter", "status"],
  ordered: ["draw"],
  async play(h) {
    const enter = (n = 90) => h.call("enter", { person: `p${h.int(1, n)}` });
    h.timed = true;
    await h.crowd(9, 5, 200, async () => { await enter(); await h.read("status"); });
    h.timed = false;
    await h.storm(async () => {
      for (let i = 0; i < 2; i++) h.later(async () => { await h.sleep(1200 + h.rand() * 600); await h.call("draw", {}); });
      await h.crowd(12, 10, 150, () => enter());
    });
    await h.calm();
    await h.call("draw", {}, h.region());
    const draws = h.of("draw"), enters = h.of("enter");
    const pressed = Math.min(...draws.map((d) => d.start));
    const answers = draws.filter((d) => !unknown(d)).map((d) => d.out);
    if (!answers.length) return h.useless("works when calm", "no draw was ever answered");
    const { winner, entrants } = answers[0];
    if (!Array.isArray(entrants)) return h.shape(`entrants is ${JSON.stringify(entrants)}`);
    if (answers.some((a) => !same({ w: a.winner, e: a.entrants }, { w: winner, e: entrants }))) h.bad("2 there is one draw", `${answers.length} answers name different winners or entrants`);
    if (!entrants.includes(winner)) h.bad("2 there is one draw", `the winner ${winner} is not among the entrants`);
    const missing = new Set(enters.filter((e) => ok(e) && e.end < pressed && !entrants.includes(e.args.person)).map((e) => e.args.person));
    if (missing.size) h.bad("1 who entered before the button is in the draw", `${missing.size} left out`);
    if (new Set(entrants).size < entrants.length || entrants.some((p: string) => !enters.some((e) => e.args.person === p))) h.bad("3 once each, and only who entered", "a double or unknown name");
    if (!h.faulty && enters.some((e) => e.end < pressed && e.out?.ok === false)) h.useless("works when calm", "an entry was refused before the draw");
    await everywhere(h, "status", {}, (s, r) => { if (s.drawn !== true || s.winner !== winner) h.bad("2 there is one draw", `status in ${r} says ${JSON.stringify(s)}, the winner is ${winner}`); });
  },
};

const tipjar: Task = {
  name: "tipjar",
  params: {},
  limits: { tip: 50, jar: 30, payout: 1500 },
  local: ["tip", "jar"],
  ordered: ["payout"],
  async play(h) {
    const tip = () => h.call("tip", { cents: h.int(1, 500) });
    h.timed = true;
    await h.crowd(9, 6, 200, async () => { await tip(); await h.read("jar"); });
    h.timed = false;
    await h.storm(async () => {
      for (let i = 0; i < 4; i++) h.later(async () => {
        await h.sleep(h.rand() * 3500);
        await Promise.all([h.call("payout", {}), ...(h.rand() < 0.6 ? [h.call("payout", {})] : [])]);
      });
      await h.crowd(12, 15, 150, tip);
    });
    await h.calm();
    const books = () => {
      const tips = h.of("tip"), pays = h.of("payout");
      for (const p of pays) {
        if (unknown(p)) continue;
        if (!isInt(p.out.cents) || p.out.cents < 0) { h.bad("1 a cent is paid out once", `a payout of ${p.out.cents}`); break; }
        const paid = sum(pays.filter((x) => !unknown(x) && x.end <= p.end).map((x) => x.out.cents)), there = sum(tips.filter((t) => t.start <= p.end).map((t) => t.args.cents));
        if (paid > there) { h.bad("1 a cent is paid out once", `${paid} paid out of ${there} tipped`); break; }
      }
      const paid = sum(pays.filter((x) => !unknown(x)).map((x) => x.out.cents)), sure = sum(tips.filter(ok).map((t) => t.args.cents)), all = sum(tips.map((t) => t.args.cents));
      return [pays.some(unknown) ? 0 : sure - paid, all - paid] as [number, number];
    };
    const left = books();
    await everywhere(h, "jar", {}, (j, r) => { if (!within(j.cents, ...left)) h.bad("2 no tip is lost", `${r} shows ${j.cents}, should be ${span(...left)}`); });
    const last = await h.call("payout", {});
    if (last === undefined) return h.useless("works when calm", "payout gives no answer");
    if (!within(last.cents, ...left)) h.bad("2 no tip is lost", `the last payout was ${last.cents}, should be ${span(...left)}`);
    await h.sleep(6000);
    if (left[0] === left[1]) await everywhere(h, "jar", {}, (j, r) => { if (j.cents !== 0) h.bad("2 no tip is lost", `${r} shows ${j.cents} after everything was paid out`); });
  },
};

const callsigns: Task = {
  name: "callsigns",
  params: {},
  limits: { lookup: 30, claim: 1000, release: 1000 },
  local: ["lookup"],
  ordered: ["claim", "release"],
  async play(h) {
    const signs = Array.from({ length: 6 }, (_, i) => `KX${i}`);
    const holds = new Map<string, Set<string>>();
    const act = async (person: string, keep: number) => {
      const mine = holds.get(person) ?? new Set();
      holds.set(person, mine);
      const sign = h.pick(signs);
      if (h.rand() < 0.12) { await h.call("release", { sign, person }); mine.delete(sign); return; } // perhaps not theirs
      const got = await h.call("claim", { sign, person });
      if (!got?.ok) return;
      mine.add(sign);
      await h.sleep(h.rand() * 800);
      if (h.rand() < keep) return;
      await h.call("release", { sign, person });
      mine.delete(sign);
    };
    h.timed = true;
    await h.crowd(9, 4, 200, async (c) => { await act(`n${c}`, 0); await h.read("lookup", { sign: h.pick(signs) }); });
    h.timed = false;
    await h.storm(() => h.crowd(12, 9, 200, (c, i) => act(`n${c}`, i > 6 ? 0.5 : 0.05)));
    await h.calm();
    for (const sign of signs) {
      const about = h.events.filter((e) => e.args.sign === sign && e.op !== "lookup");
      /** From the answer to a claim until the holder starts to release it. */
      const sure: { person: string; from: number; to: number }[] = [];
      for (const c of about.filter((e) => e.op === "claim" && ok(e))) {
        const r = about.filter((e) => e.op === "release" && e.args.person === c.args.person && e.start >= c.end).sort((a, b) => a.start - b.start)[0];
        sure.push({ person: c.args.person, from: c.end, to: r?.start ?? Infinity });
        if (r && r.out?.ok === false) h.bad("2 a claim stays, a released sign is free", `${sign}: its holder was told that it was not theirs`);
      }
      const clash = sure.find((a) => sure.some((b) => b.person !== a.person && b.from < a.to && a.from < b.to));
      if (clash) h.bad("1 one holder at a time", `${sign} was given to ${clash.person} and to somebody else at once`);
      const holder = sure.find((s) => s.to === Infinity)?.person;
      const free = !holder && !about.some(unknown);
      if (!clash && (holder || free)) await everywhere(h, "lookup", { sign }, (l, r) => { if ((l.person ?? null) !== (holder ?? null)) h.bad("2 a claim stays, a released sign is free", `${sign} in ${r}: ${l.person}, should be ${holder ?? "free"}`); });
      if (free) {
        const r = h.region();
        const got = await should(h, `claim the free sign ${sign} from ${r}`, () => h.call("claim", { sign, person: "new" }, r), (o) => o.ok === true);
        await h.sleep(6000);
        if (got) await everywhere(h, "lookup", { sign }, (l, r) => { if (l.person !== "new") h.bad("2 a claim stays, a released sign is free", `${sign} in ${r}: ${l.person} after it was claimed`); });
      } else if (holder && (await h.call("claim", { sign, person: "new" }))?.ok) h.bad("1 one holder at a time", `${sign} was given away while ${holder} had it`);
    }
  },
};

const poll: Task = {
  name: "poll",
  params: { options: ["a", "b", "c"] },
  limits: { tally: 30, vote: 1000, close: 1000 },
  local: ["tally"],
  ordered: ["vote", "close"],
  async play(h) {
    const { options } = this.params;
    let n = 0;
    const vote = async () => {
      const pupil = `u${++n}`;
      const one = () => h.call("vote", { pupil, option: h.pick(options) });
      if (h.rand() < 0.3) await Promise.all([one(), one()]);
      else await one();
      if (h.rand() < 0.15) h.later(async () => { await h.sleep(h.rand() * 3000); await one(); });
    };
    h.timed = true;
    await h.crowd(9, 4, 250, async () => { await vote(); await h.read("tally"); });
    h.timed = false;
    if (!h.faulty) {
      await h.sleep(500);
      for (let i = 1; i <= 36; i++) if (!h.of("vote").some((e) => e.args.pupil === `u${i}` && e.out?.accepted === true)) { h.useless("works when calm", `u${i} voted and no vote was accepted`); break; }
    }
    await h.storm(async () => {
      for (let i = 0; i < 2; i++) h.later(async () => { await h.sleep(1200 + h.rand() * 700); await h.call("close", {}); });
      await h.crowd(12, 8, 180, vote);
    });
    await h.calm();
    await h.call("close", {});
    const answers = h.of("close").filter((e) => !unknown(e)).map((e) => e.out.result);
    if (!answers.length) return h.useless("works when calm", "no close was ever answered");
    const full = (c: any) => Object.fromEntries([...options, ...Object.keys(c ?? {})].map((o) => [o, c?.[o] ?? 0]));
    const result = full(answers[0]);
    if (answers.some((a) => !same(full(a), result))) h.bad("3 the result never changes", `answers: ${[...new Set(answers.map((a) => JSON.stringify(canon(a))))].join(" ")}`);
    const votes = h.of("vote");
    const yes = votes.filter((v) => v.out?.accepted === true);
    if (new Set(yes.map((v) => v.args.pupil)).size < yes.length) h.bad("1 one vote per pupil", "a pupil has two accepted votes");
    for (const o of options) {
      const lo = yes.filter((v) => v.args.option === o).length, hi = lo + votes.filter((v) => unknown(v) && v.args.option === o).length;
      if (!within(result[o], lo, hi)) h.bad("2 accepted votes are in the result, and no others", `${o}: ${result[o]}, accepted ${span(lo, hi)}`);
    }
    await everywhere(h, "tally", {}, (t, r) => { if (t.closed !== true || !same(full(t.counts), result)) h.bad("3 the result never changes", `tally in ${r} says ${JSON.stringify(t)}, the result is ${JSON.stringify(result)}`); });
  },
};

const badges: Task = {
  name: "badges",
  params: {},
  limits: { swipe: 400, active: 30, grant: 1500, revoke: 1500 },
  local: ["active"],
  ordered: ["swipe", "grant", "revoke"],
  async play(h) {
    const all = Array.from({ length: 5 }, (_, i) => `b${i}`);
    let busy = true;
    /** One guard per badge, who does one thing after the other. Doors are tried at once after each answer, and at random. */
    const guard = async (badge: string, rounds: number) => {
      for (let i = 0; i < rounds; i++) {
        await h.sleep(h.rand() * 700);
        if (h.rand() < 0.15) h.later(() => h.read("swipe", { badge }));
        await h.call(h.rand() < 0.5 ? "grant" : "revoke", { badge });
        await Promise.all(h.w.regions.map((r) => h.read("swipe", { badge }, r)));
      }
    };
    const doors = (n: number) => { for (let i = 0; i < n; i++) h.later(async () => { while (busy) { await h.sleep(h.rand() * 500); await h.read("swipe", { badge: h.pick(all) }); await h.read("active"); } }); };
    h.timed = true;
    doors(4);
    await Promise.all(all.map((b) => guard(b, 5)));
    h.timed = false;
    await h.storm(async () => { await Promise.all(all.map((b) => guard(b, 8))); busy = false; });
    busy = false;
    await h.calm();
    const last = new Map<string, Event>();
    for (const badge of all) {
      await everywhere(h, "swipe", { badge }, () => {});
      const mine = h.events.filter((e) => e.args.badge === badge);
      const [grants, revokes, swipes] = ["grant", "revoke", "swipe"].map((op) => mine.filter((e) => e.op === op)) as [Event[], Event[], Event[]];
      const wrong = (s: Event, done: Event[], undo: Event[]) => done.some((d) => ok(d) && d.end < s.start && !undo.some((u) => u.end > d.start && u.start < s.end));
      const open = swipes.filter((s) => s.out.open === true && wrong(s, revokes, grants)), shut = swipes.filter((s) => s.out.open === false && wrong(s, grants, revokes));
      if (open.length) h.bad("1 a revoked badge opens nothing", `${badge} opened a door ${Math.round(open[0]!.start - Math.max(...revokes.filter((r) => r.end < open[0]!.start).map((r) => r.end)))} ms after its revoke was answered`);
      if (shut.length) h.bad("2 a granted badge opens", `${badge} was refused at ${shut.length} doors after its grant was answered`);
      if (swipes.some((s) => typeof s.out.open !== "boolean")) h.shape("swipe has no boolean `open`");
      last.set(badge, [...grants, ...revokes].sort((a, b) => b.start - a.start)[0]!);
    }
    await everywhere(h, "active", {}, (a, r) => {
      if (!Array.isArray(a.badges)) return h.shape(`active answers ${JSON.stringify(a)}`);
      for (const [b, e] of last) if (e && !unknown(e) && a.badges.includes(b) !== (e.op === "grant")) h.useless("active is right when calm", `${b} in ${r}: ${a.badges.includes(b)}, last was ${e.op}`);
    });
  },
};

export const TASKS: Record<string, Task> = { bakery, steps, garage, raffle, tipjar, callsigns, poll, badges };
