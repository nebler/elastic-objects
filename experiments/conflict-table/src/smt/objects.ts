/** Four objects for the solver, by hand from their TypeScript. Texts are numbers here: user 1, agent 2, task 0. */
import { type FieldEnc, type ObjectEnc, type T, and, bool, counter, counters, int, ite, map, maxes, members, no, not, num, or, quantity, register, rows, yes } from "./fields.js";

/** A planted mistake, for src/check.ts: does the comparison with the code notice? */
let planted = "";
export const plant = (name: string) => void (planted = name);
const is = (name: string) => planted === name;
export const MISTAKES: Record<string, string[]> = {
  TicketSale: ["buy does not count the sale", "addTickets forgets the total", "in a tie the last register wins"],
  SwarmBoard: ["a lease never ends", "a lease ends 1 ms early", "heartbeats do not matter", "the fence is not looked at", "the refund is lost", "a repeated complete is refused", "looksNew is turned round"],
  Poll: ["a close counts as a vote", "in a tie the last register wins"],
  "Allowance, benchmark": ["overrun is not written down", "settle returns everything"],
};

const zero = num(0);
const N = 3;
const LEASE = 30_000;
const [OPEN, HELD, DONE] = [0, 1, 2];
/** `take(n)`: what it takes from the pool, and whether it did. */
const take = (pool: T, n: T | number) => ({ ok: pool.ge(n), take: ite(pool.ge(n), n, 0), put: zero });

/** A sale as "ticket -> buyer", which is a log whose records have different tickets. d: { on, key, n }. */
const sales: FieldEnc = counters;

export const ticketSale: ObjectEnc = {
  name: "TicketSale",
  fields: { stock: quantity, released: register([int]), sales, sold: counter, queue: counter },
  pools: ["stock"],
  rule: (s) => s.sold.add(s.stock).eq(s.released.v[0]),
  shape: (s) => and(s.stock.ge(0), s.sold.ge(0)),
  unused: (s, serial) => s.sales.select(serial).eq(0),
  methods: {
    join: { args: ["user"], run: () => ({ d: { queue: num(1) }, answer: [] }) },
    buy: {
      args: ["user"], given: (a) => a.user.gt(0),
      run: (_s, a, env) => {
        const t = take(env.pool.stock, 1);
        return { d: { stock: t, sales: { on: t.ok, key: env.serial, n: a.user }, sold: ite(t.ok, is("buy does not count the sale") ? 0 : 1, 0) }, answer: [t.ok, ite(t.ok, env.serial, -1)] };
      },
    },
    addTickets: {
      args: ["n"], given: (a) => a.n.ge(0),
      run: (s, a) => {
        const total = s.released.v[0].add(a.n);
        return { d: { stock: { take: zero, put: a.n }, released: { on: is("addTickets forgets the total") ? no : yes, v: [total] } }, answer: [total] };
      },
    },
  },
};

/** The board with three tasks. `order` never changes, `area` is left out, `budgetCents` is never written. */
export const swarmBoard: ObjectEnc = (() => {
  const row = (s: any, i: number) => ({ rev: s.tasks[i].v[0], status: s.tasks[i].v[1], agent: s.tasks[i].v[2], at: s.tasks[i].v[3] });
  const max = (a: T, b: T) => ite(a.ge(b), a, b);
  const claimable = (s: any, i: number, now: T) => {
    const t = row(s, i);
    const since = is("heartbeats do not matter") ? t.at : max(t.at, s.beats.select(t.agent));
    const over = is("a lease never ends") ? no : now.sub(since).gt(is("a lease ends 1 ms early") ? LEASE - 1 : LEASE);
    return or(t.status.eq(OPEN), and(t.status.eq(HELD), over));
  };
  const claim = (s: any, wins: T[], agent: T, now: T) => ({
    d: { tasks: wins.map((on, i) => ({ on, v: [row(s, i).rev.add(1), num(HELD), agent, now] })) },
    answer: [wins.reduce((out, w, i) => ite(w, i, out), num(-1)), wins.reduce((out, w, i) => ite(w, row(s, i).rev.add(1), out), num(-1))],
  });
  const settle = (status: number) => ({
    args: ["agent", "task", "fence", "refund"], given: (a: any) => and(a.refund.ge(0), a.agent.gt(0)),
    run: (s: any, a: any, env: any) => {
      const at = (f: (t: ReturnType<typeof row>) => T) => or(...[0, 1, 2].map((i) => and(a.task.eq(i), f(row(s, i)))));
      const again = at((t) => and(t.status.eq(status), t.agent.eq(a.agent), t.rev.eq(a.fence.add(1))));
      const fits = (i: number) => and(not(again), a.task.eq(i), row(s, i).status.eq(HELD), row(s, i).agent.eq(a.agent), is("the fence is not looked at") ? yes : row(s, i).rev.eq(a.fence));
      const any = or(...[0, 1, 2].map(fits));
      return {
        d: {
          budget: { take: zero, put: is("the refund is lost") ? zero : ite(any, a.refund, 0) },
          tasks: [0, 1, 2].map((i) => ({ on: fits(i), v: [row(s, i).rev.add(1), num(status), row(s, i).agent, env.now] })),
          ...(status === DONE && { done: { on: any, v: [s.done.v[0].add(1)] } }),
        },
        answer: [is("a repeated complete is refused") ? any : or(again, any)],
      };
    },
  });
  return {
    name: "SwarmBoard",
    fields: { budget: quantity, tasks: rows(N, [int, int, int, int]), done: register([int]), tokens: maxes, beats: maxes, found: members, seen: members },
    pools: ["budget"],
    rule: (s) => [0, 1, 2].reduce((n, i) => n.add(ite(row(s, i).status.eq(DONE), 1, 0)), zero).eq(s.done.v[0]),
    shape: (s) => and(s.budget.ge(0), ...[0, 1, 2].map((i) => and(row(s, i).rev.ge(0), row(s, i).status.ge(0), row(s, i).status.le(2)))),
    methods: {
      report: { args: ["agent", "tokens"], given: (a) => a.agent.gt(0), run: (_s, a, env) => ({ d: { tokens: { on: yes, key: a.agent, n: a.tokens }, beats: { on: yes, key: a.agent, n: env.now } }, answer: [] }) },
      // A vote is the number 1000 * finding + agent. `seen` is "has any vote", which the code gets from the size of the set.
      finding: { args: ["finding", "agent"], given: (a) => and(a.agent.gt(0), a.agent.lt(1000), a.finding.ge(0)), run: (s, a) => ({ d: { found: { on: yes, key: a.finding.mul(1000).add(a.agent) }, seen: { on: yes, key: a.finding } }, answer: [is("looksNew is turned round") ? s.seen.select(a.finding) : not(s.seen.select(a.finding))] }) },
      reserve: { args: ["cents"], given: (a) => a.cents.ge(1), run: (_s, a, env) => { const t = take(env.pool.budget, a.cents); return { d: { budget: t }, answer: [t.take] }; } },
      claim: { args: ["agent", "task"], given: (a) => a.agent.gt(0), run: (s, a, env) => claim(s, [0, 1, 2].map((i) => and(a.task.eq(i), claimable(s, i, env.now))), a.agent, env.now) },
      claimNext: { args: ["agent"], given: (a) => a.agent.gt(0), run: (s, a, env) => claim(s, [0, 1, 2].map((i) => and(claimable(s, i, env.now), ...Array.from({ length: i }, (_, j) => not(claimable(s, j, env.now))))), a.agent, env.now) },
      complete: settle(DONE),
      release: settle(OPEN),
    },
  };
})();

const close = { args: [], run: (s: any) => ({ d: { result: { on: yes, v: [yes, s.votes] }, ...(is("a close counts as a vote") && { votes: { on: yes, key: zero, n: num(1) } }) }, answer: [s.votes] }) };
/** `closeExact` has the same body. That it hears of more votes is a matter of when it runs, not of what it does. */
export const poll: ObjectEnc = {
  name: "Poll",
  fields: { votes: counters, result: register([bool, map]) },
  pools: [],
  rule: () => yes,
  shape: () => yes,
  methods: { vote: { args: ["option"], run: (_s, a) => ({ d: { votes: { on: yes, key: a.option, n: num(1) } }, answer: [] }) }, closeNow: close, closeExact: close },
};

/** experiments/allowance-bench: no holds table, so `settle` is told what was held. */
export const smallAllowance: ObjectEnc = {
  name: "Allowance, benchmark",
  fields: { budget: quantity, overrun: counter },
  pools: ["budget"],
  rule: () => yes,
  shape: (s) => s.budget.ge(0),
  methods: {
    reserve: { args: ["units"], given: (a) => a.units.ge(1), run: (_s, a, env) => { const t = take(env.pool.budget, a.units); return { d: { budget: t }, answer: [t.ok] }; } },
    settle: {
      args: ["held", "cost"], given: (a) => and(a.held.ge(0), a.cost.ge(0)),
      run: (_s, a, env) => {
        const more = a.cost.sub(a.held);
        const [less, wants] = [a.cost.lt(a.held), a.cost.gt(a.held)];
        const got = and(wants, env.pool.budget.ge(more));
        return { d: { budget: { take: ite(got, more, 0), put: ite(less, is("settle returns everything") ? a.held : a.held.sub(a.cost), 0) }, overrun: is("overrun is not written down") ? zero : ite(and(wants, not(got)), more, 0) }, answer: [] };
      },
    },
  },
};
export const ENCODED = [ticketSale, swarmBoard, poll, smallAllowance];
