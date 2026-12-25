/**
 * npm run check-encoding : is the encoding the same program as the TypeScript?
 *
 * Random runs on the real definitions. At each state one call, two calls on two
 * copies, and two against one, run in the code and in the encoding with the same numbers, and
 * the new state, the joined state and the answer must be equal. Then the same
 * with mistakes planted in the encoding: each must be noticed. Counts only.
 */
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { type Rand, seeded } from "@rt/core/clock.js";
import { Bench, type Call, type Node, show } from "./bench.js";
import { type T, Z, and, api, bool, emptyInts, no, not, num, tie, yes } from "./smt/fields.js";
import { type Step, equal, part } from "./smt/ask.js";
import { ENCODED, MISTAKES, plant } from "./smt/objects.js";
import { SUBJECTS } from "./subjects.js";

/** What ties an object to its encoding, also by hand: how to write its state, arguments and answers as numbers. */
interface Link {
  params: unknown;
  now: number;
  ticks: number[];
  call(r: Rand): { m: string; a: Record<string, number | undefined> };
  args(m: string, a: Record<string, number | undefined>): unknown;
  state(v: any): Record<string, any>;
  answer(m: string, x: any): T[];
  serial?(x: any): number;
}
type Asked = ReturnType<Link["call"]>;
const int = (r: Rand, n: number) => Math.floor(r() * n);
const pick = <X>(r: Rand, xs: X[]) => xs[int(r, xs.length)]!;
const id = (s: string) => Number(s.slice(1));
const ints = (es: Iterable<[number, number]>) => [...es].reduce((m, [k, n]) => m.store(num(k), num(n)), emptyInts());
const bits = (ks: Iterable<number>) => [...ks].reduce((m, k) => m.store(num(k), yes), Z.Array.K(Z.Int.sort(), no));
const reg = (...v: T[]) => ({ rev: num(0), v });
const truth = (b: boolean) => (b ? yes : no);
void bool;

const STATUS = ["open", "held", "done"];
const LINKS: Record<string, Link> = {
  TicketSale: {
    params: { tickets: 3 }, now: 0, ticks: [],
    call: (r) => pick(r, [{ m: "join", a: { user: 1 } }, { m: "buy", a: { user: 1 + int(r, 3) } }, { m: "buy", a: { user: 1 } }, { m: "addTickets", a: { n: int(r, 3) } }]),
    args: (m, a) => (m === "addTickets" ? a : { userId: `u${a.user}` }),
    state: (v) => ({ stock: num(v.stock.value()), released: reg(num(v.released.value())), sold: num(v.sales.value().length), queue: num(v.queue.value()), sales: ints(v.sales.value().map((x: any) => [x.ticketId, id(x.userId)])) }),
    answer: (m, x) => (m === "buy" ? [truth(!x.soldOut), num(x.soldOut ? -1 : x.ticketId)] : m === "addTickets" ? [num(x.total)] : []),
    serial: (x) => x?.ticketId ?? 0,
  },
  SwarmBoard: {
    params: { budgetCents: 9, tasks: ["t0", "t1", "t2"].map((t) => ({ id: t, area: "core" })) }, now: 1000, ticks: [1, 29_999, 30_000, 31_000],
    call(r) {
      const agent = 1 + int(r, 2);
      const task = int(r, 4);
      const m = pick(r, ["report", "finding", "reserve", "claim", "claim", "claimNext", "complete", "release"]);
      const all: Record<string, number> = { agent, task, tokens: int(r, 9), finding: int(r, 2), cents: 1 + int(r, 6), fence: 1 + int(r, 3), refund: int(r, 4) };
      return { m, a: Object.fromEntries(ENCODED[1]!.methods[m]!.args.map((k) => [k, all[k]!])) };
    },
    args: (m, a) => {
      const agent = `a${a.agent}`;
      if (m === "finding") return { agent, area: "core", key: `f${a.finding}` };
      if (m === "reserve") return { cents: a.cents };
      return { agent, ...(a.task !== undefined && { taskId: `t${a.task}` }), ...(a.tokens !== undefined && { tokens: a.tokens }), ...(a.fence !== undefined && { fence: a.fence, refundCents: a.refund }) };
    },
    state: (v) => {
      const found = [...v.findings.at("core").entries()].flatMap(([k, by]: any) => [...by.value()].map((g: string) => id(k) * 1000 + id(g)));
      const each = (f: any) => ints([...f.entries()].map(([k, x]: any) => [id(k), x.value()]));
      return {
        budget: num(v.budget.value()), done: reg(num(v.done.value())), tokens: each(v.tokens), beats: each(v.beats),
        found: bits(found), seen: bits(new Set(found.map((x) => Math.floor(x / 1000)))),
        tasks: [0, 1, 2].map((i) => { const t = v.tasks.get(`t${i}`); return reg(num(t.rev), num(STATUS.indexOf(t.status)), num(t.agent ? id(t.agent) : 0), num(t.at)); }),
      };
    },
    answer: (m, x) => (m === "finding" ? [truth(x.looksNew)] : m === "reserve" ? [num(x.granted)] : m.startsWith("claim") ? [num(x.won ? id(x.taskId) : -1), num(x.won ? x.fence : -1)] : m === "report" ? [] : [truth(x.accepted)]),
  },
  Poll: {
    params: undefined, now: 0, ticks: [],
    call: (r) => pick(r, [{ m: "vote", a: { option: int(r, 3) } }, { m: "vote", a: { option: int(r, 3) } }, { m: "closeNow", a: {} }, { m: "closeExact", a: {} }]),
    args: (m, a) => (m === "vote" ? { option: `o${a.option}` } : undefined),
    state: (v) => ({ votes: ints([...v.votes.entries()].map(([k, c]: any) => [id(k), c.value()])), result: reg(truth(v.result.value() !== null), ints(Object.entries(v.result.value() ?? {}).map(([k, n]) => [id(k), n as number]))) }),
    answer: (m, x) => (m === "vote" ? [] : [ints(Object.entries(x).map(([k, n]) => [id(k), n as number]))]),
  },
  "Allowance, benchmark": {
    params: { units: 7 }, now: 0, ticks: [],
    call: (r) => (r() < 0.4 ? { m: "reserve", a: { units: 1 + int(r, 4) } } : { m: "settle", a: { held: int(r, 5), cost: int(r, 7) } }),
    args: (_m, a) => a,
    state: (v) => ({ budget: num(v.budget.value()), overrun: num(v.overrun.value()) }),
    answer: (m, x) => (m === "reserve" ? [truth(x)] : []),
  },
};

const z = new Z.Solver();
const differs = async (same: T) => {
  z.push();
  z.add(not(same));
  const r = await z.check();
  z.pop();
  if (r === "unknown") throw new Error("the solver gave up on plain numbers");
  return r === "sat";
};

/** Steps until the encoding and the code differ, or null after `steps`. */
async function compare(name: string, steps: number, seed = Number(process.env.SEED ?? 1)): Promise<{ after: number; what: string } | null> {
  const [o, l] = [ENCODED.find((e) => e.name === name)!, LINKS[name]!];
  const b = new Bench(SUBJECTS.find((s) => s.id === name)!.def, l.params, l.now);
  const rand = seeded(seed);
  let n: Node = b.start;
  let last: Asked | null = null;
  for (let k = 1; k <= steps; k++) {
    if (n.path.length > 14) n = b.start;
    if (l.ticks.length && rand() < 0.4) n = { ...n, now: n.now + pick(rand, l.ticks) };
    // Now and then the last call again: a repeated call has a branch of its own.
    const again: boolean = !process.env.OLD && last !== null && rand() < 0.2;
    const cx: Asked = again ? last! : l.call(rand);
    const [cw, cy] = [l.call(rand), l.call(rand)];
    last = cx;
    const real = (c: typeof cx): Call => ({ method: c.m, args: l.args(c.m, c.a) });
    const enc = (c: typeof cx, answer: any): Step => ({ m: c.m, a: Object.fromEntries(Object.entries(c.a).map(([q, v]) => [q, num(v!)])), serial: num(l.serial?.(answer) ?? 0), now: num(n.now) });
    const says = (c: typeof cx, terms: T[], answer: any) => {
      if (typeof answer === "string" && answer.startsWith("threw")) throw new Error(`${name}.${c.m}: ${answer}`);
      return l.answer(c.m, answer).map((q, i) => q.eq(terms[i]));
    };
    const s = l.state(b.view(n.state));
    const same: T[] = [];
    // One call; two calls apart; and with one copy a call ahead.
    for (const [as, bs] of [[[cx], []], [[cx], [cy]], [[cx, cw], [cy]]]) {
      const code = b.split(n, as!.map(real), bs!.map(real));
      const says_ = code.answers;
      const m = part(o, s, as!.map((c, i) => enc(c, says_[i])), bs!.map((c, i) => enc(c, says_[as!.length + i])));
      same.push(equal(o, m.one, l.state(b.view(code.one))), equal(o, m.two, l.state(b.view(code.two))));
      as!.forEach((c, i) => same.push(...says(c, m.a.answers[i]!, says_[i])));
      bs!.forEach((c, i) => same.push(...says(c, m.b.answers[i]!, says_[as!.length + i])));
    }
    const next = b.after(n, real(cx), b.run(n, real(cx), "A"), "A");
    if (await differs(and(...same))) {
      if (process.env.WHY) for (const [i, q] of same.entries()) if (await differs(q)) console.error(k, i, cx, cw, cy, show(b.contents(n.state)), (await Z.simplify(q)).toString());
      return { after: k, what: `${cx.m}, ${cw.m} | ${cy.m}` };
    }
    n = next;
  }
  return null;
}

const STEPS = Number(process.env.STEPS ?? 300);
const only = process.argv[2];
if (only) {
  const lines: string[] = [];
  let ok = true;
  const row = (what: string, r: Awaited<ReturnType<typeof compare>>) => lines.push(`"${only}","${what}",${r ? r.after : STEPS},${r ? "differs" : "equal"},"${r?.what ?? ""}"`);
  const plain = await compare(only, STEPS);
  ok &&= plain === null;
  row("as written", plain);
  for (const m of MISTAKES[only]!) {
    plant(m);
    tie.last = m.startsWith("in a tie");
    const found = await compare(only, STEPS);
    ok &&= found !== null;
    row(m, found);
  }
  await new Promise<void>((done) => process.stdout.write(`${lines.join("\n")}\n`, () => done()));
  api.em.PThread.terminateAllThreads();
  process.exit(ok ? 0 : 1);
}
api.em.PThread.terminateAllThreads();
const parts = await Promise.all(Object.keys(LINKS).map((name) => new Promise<{ text: string; code: number | null }>((done) => {
  const p = spawn(process.execPath, ["--import", "tsx", fileURLToPath(import.meta.url), name], { stdio: ["ignore", "pipe", "inherit"] });
  let text = "";
  p.stdout.on("data", (d) => (text += d));
  p.on("close", (code) => done({ text, code }));
})));
const csv = `object,encoding,steps,the encoding and the code,at\n${parts.map((p) => p.text).join("")}`;
writeFileSync("results/encoding-check.csv", csv);
console.log(csv);
process.exit(parts.every((p) => p.code === 0) ? 0 : 1);
