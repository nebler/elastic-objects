/** Every object of the repository that can be loaded, with a small pool of arguments per method. */
import "./hooks.js";
import { TICK } from "./bench.js";
import type { Subject } from "./derive.js";
import { swarmBoard, ticketSale } from "../../../examples/lib/generators.js";
import { SwarmBoard } from "../../../examples/agent-swarm/swarm-board.js";
import { TicketSale } from "../../../runtime/examples/ticket-sale.js";
import { TicketSale as QuickStart } from "../../../runtime/examples/quick-start/ticket-sale.js";
import { type Books, type Entry, Allowance } from "../../../products/allowance/src/allowance.js";
import { Central, Naive } from "../../../products/allowance/test/baselines.js";
import { Allowance as SmallAllowance } from "../../allowance-bench/src/allowance.js";
import * as atlas from "../../atlas/objects/index.js";
import * as site from "../../../site/src/snippets/budget.js";
import { Checkout } from "../../../site/src/snippets/checkout.js";
import { Right, Wrong } from "../../../site/src/snippets/one-per-user.js";
import { Playground } from "../../../site/src/snippets/playground.js";
import { Poll } from "../../../site/src/snippets/poll.js";
import { ShopV1, ShopV2, ShopV3 } from "../../../site/src/snippets/versions.js";
import { SpendBudget } from "../../../reviews/round2/spend-budget.js";
import { TripDoc } from "../../../reviews/round2/trip-doc.js";
import { FailoverBudget, Probe, Stock } from "./copied.js";
/** Its other imports need Cloudflare's types, so the type checker does not follow it. */
const lab = (await import(["../../../deploy", "worker/src/objects.js"].join("/"))) as { Sale: Subject["def"]; Budget: Subject["def"] };

export interface Named extends Subject {
  id: string;
  file: string;
  /** Who wrote the rule: "author" (in code), "comment" (the author's words, my code), or nobody. */
  ruleBy: "author" | "comment" | "nobody";
  /** Wrong on purpose, says its author. */
  wrong?: true;
}

const none = [undefined];
/** The three that are wrong on purpose are kept: the tool has to find them. */
const users = [{ userId: "u0" }, { userId: "u1" }];
const sale = (def: any, id: string, file: string): Named => ({
  id, file, def, ruleBy: "author", params: { tickets: 2 }, rule: ticketSale.rule as any,
  calls: { stock: none, join: [users[0]], buy: users, addTickets: [{ n: 0 }, { n: 1 }, { n: 2 }] }, depth: 4,
});

/** As in allowance.ts, which does not export it. */
const bucketOf = (token: string) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < token.length; i++) h = Math.imul(h ^ token.charCodeAt(i), 0x01000193);
  return String((h >>> 0) % 32);
};
/** In a run the first reservation gets unit 0. The second, after 4 units, gets 4. */
const [h1, h2] = [`${bucketOf("t1")}.0`, `${bucketOf("t2")}.4`];
const books = (s: any) => {
  const b: Books = s.books.value();
  const closed = new Set([...s.entries.entries()].map(([k]: any) => k));
  const held = [...s.holds.entries()].flatMap(([, l]: any) => l.value()).filter((h: any) => !closed.has(h.id)).reduce((n: number, h: any) => n + h.amount, 0);
  const seqs = [...s.entries.entries()].map(([, e]: any) => (e as Entry).seq);
  return s.free.value() + held + b.charged + b.lapsed === b.minted + b.debt && new Set(seqs).size === seqs.length;
};
const reserve = (token: string, amount: number) => ({ token, call: "c", amount, ttlMs: 1500 });
const allowance = (refill: boolean): Named => ({
  id: refill ? "Allowance, with refill" : "Allowance", file: "products/allowance/src/allowance.ts", def: Allowance, ruleBy: "comment", rule: books,
  params: { amount: 10, ...(refill && { refill: { everyMs: 1000 }, now: 5000 }) }, now: 5000,
  calls: {
    reserve: [reserve("t1", 4), reserve("t2", 5)],
    settle: [{ items: [{ hold: h1, used: 2 }] }, { items: [{ hold: h1, used: 4 }] }, { items: [{ hold: h2, used: 9 }], asDebt: true }],
    release: [{ items: [{ hold: h1 }] }, { items: [{ token: "t1" }] }],
    topUp: [{ ref: "i1", amount: 5 }, { ref: "i2", amount: 5 }],
    tend: [{}],
    page: [{ after: 0, limit: 10 }],
    forget: [{ through: 9 }],
    status: [{}],
  },
  ticks: [2000], depth: 3, budget: 70, branches: 600,
  // A hold that expired long ago and is still on record: `forget` may drop it while a late `settle` arrives.
  from: refill ? [] : [[{ method: "reserve", args: reserve("t1", 4) }, { method: TICK, args: 2000 }, { method: "tend", args: {} }, { method: TICK, args: 700_000 }]],
});

const hold = (fence: number, agent = "a0", taskId = "t0") => ({ agent, taskId, fence, refundCents: 2 });
const from = (o: any) => ({ params: o.params, rule: o.rule });
const A = "experiments/atlas/objects/index.ts";
const window = 60_000;

export const SUBJECTS: Named[] = [
  sale(TicketSale, "TicketSale", "runtime/examples/ticket-sale.ts"),
  sale(QuickStart, "TicketSale, quick start", "runtime/examples/quick-start/ticket-sale.ts"),
  {
    id: "SwarmBoard", file: "examples/agent-swarm/swarm-board.ts", def: SwarmBoard, ruleBy: "author", rule: swarmBoard.rule as any,
    params: { budgetCents: 10, tasks: ["t0", "t1"].map((id) => ({ id, area: "core" })) },
    calls: {
      status: none, open: [{ limit: 2, offset: 0 }], findings: [{ area: "core" }], leaderboard: [{ top: 3 }],
      report: [{ agent: "a0", tokens: 5 }, { agent: "a0", tokens: 9 }],
      finding: [{ agent: "a0", area: "core", key: "f" }, { agent: "a1", area: "core", key: "f" }],
      reserve: [{ cents: 6 }],
      claim: [{ agent: "a0", taskId: "t0" }, { agent: "a1", taskId: "t0" }, { agent: "a1", taskId: "t1" }],
      claimNext: [{ agent: "a0" }, { agent: "a1" }],
      complete: [hold(1), hold(2)], release: [hold(1), hold(1, "a1", "t1")],
    },
    ticks: [31_000], depth: 4, budget: 100, branches: 1200,
  },
  allowance(false),
  allowance(true),
  { id: "Naive (baseline)", file: "products/allowance/test/baselines.ts", def: Naive, ruleBy: "nobody", params: { amount: 5 }, calls: { check: none, checkEstimate: [{ amount: 3 }], record: [{ used: 2 }, { used: 3 }] } },
  { id: "Central (baseline)", file: "products/allowance/test/baselines.ts", def: Central, ruleBy: "nobody", params: { amount: 5 }, calls: { reserve: [{ amount: 2 }, { amount: 3 }], settle: [{ back: 1 }, { back: 2 }] } },
  { id: "Reactions", file: A, def: atlas.Reactions, ruleBy: "nobody", params: undefined, calls: { totals: none, react: [{ emoji: "a" }, { emoji: "b" }], close: none } },
  { id: "Auction", file: A, def: atlas.Auction, ruleBy: "nobody", params: { endsAt: 5000 }, calls: { view: none, bid: [["b0", 1], ["b1", 1], ["b1", 2], ["b0", 3]].map(([bidder, amount]) => ({ bidder, amount })) }, ticks: [2500] },
  { id: "Leaderboard", file: A, def: atlas.Leaderboard, ruleBy: "nobody", params: undefined, calls: { top: [{ n: 2 }], submit: [["p0", 1], ["p0", 2], ["p1", 1]].map(([player, score]) => ({ player, score })) } },
  { id: "Bucket", file: A, def: atlas.Bucket, ruleBy: "author", params: { burst: 3 }, rule: (s) => s.tokens.value() >= 0 && s.tokens.value() <= 3, calls: { take: none, refill: [1, 2, 3].map((window) => ({ window, add: 2, burst: 3 })) }, depth: 6 },
  { id: "Pacing", file: A, def: atlas.Pacing, ruleBy: "author", params: { budget: 9 }, rule: (s) => s.budgetLeft.value() >= 0 && s.released.value() + s.budgetLeft.value() <= 9, calls: { status: none, spend: [{ cents: 1 }, { cents: 3 }], release: [1, 2].map((slice) => ({ slice, cents: 4 })) }, depth: 5 },
  { id: "Economy", file: A, def: atlas.Economy, ruleBy: "author", params: { cap: 3 }, rule: (s) => atlas.economyRule(s, 3), calls: { item: [{ item: "0" }], mint: [{ player: "p0" }, { player: "p1" }], trade: [["0", "p0", "p1"], ["0", "p0", "p2"], ["1", "p1", "p0"], ["0", "p1", "p0"]].map(([item, from, to]) => ({ item, from, to })) } },
  { id: "Presence", file: A, def: atlas.Presence, ruleBy: "nobody", params: undefined, calls: { online: none, beat: [{ user: "u0" }, { user: "u1" }], leave: [{ user: "u0" }] }, ticks: [11_000] },
  { id: "Promo", file: A, def: atlas.Promo, ruleBy: "author", params: { cap: 2 }, rule: (s) => [...s.claims.entries()].length + s.stock.value() === 2, calls: { left: none, claim: ["u0", "u1", "u2"].map((user) => ({ user })) } },
  { id: "PromoWrong", file: A, def: atlas.PromoWrong, wrong: true, ruleBy: "author", ...from(atlas.promoWrongCheck), calls: { claim: ["u0", "u1"].map((user) => ({ user })) } },
  { id: "Wallet", file: A, def: atlas.Wallet, ruleBy: "author", params: { cents: 5 }, rule: (s) => atlas.walletRule(s, 5), calls: { balance: none, debit: [{ cents: 2, feature: "a" }, { cents: 3, feature: "a" }], topUp: [{ payment: "p0", cents: 4 }, { payment: "p1", cents: 4 }] } },
  { id: "ReactionsWrong", file: A, def: atlas.ReactionsWrong, wrong: true, ruleBy: "author", ...from(atlas.reactionsWrongCheck), calls: { react: none, close: none } },
  { id: "BucketPeek", file: A, def: atlas.BucketPeek, ruleBy: "author", params: { burst: 3 }, rule: (s) => s.tokens.value() <= 3, calls: { take: none, refill: [1, 2, 3].map((window) => ({ window, burst: 3 })) }, depth: 6 },
  { id: "Stock", file: "experiments/atlas/src/repro-scarcity.ts (copied)", def: Stock, ruleBy: "nobody", params: 3, calls: { take: [1, 2], put: [1, 2] } },
  { id: "Probe", file: "experiments/adaptive/src/today.ts (copied)", def: Probe, ruleBy: "nobody", params: undefined, calls: { look: none, add: none, put: [{ v: 1 }, { v: 2 }] } },
  { id: "Budget, failover spike", file: "experiments/failover/src/world.ts (copied)", def: FailoverBudget, ruleBy: "nobody", params: { units: 2 }, calls: { spend: [{ id: "i" }, { id: "j" }], hit: [{ id: "i" }], bump: [{ id: "i" }, { id: "j" }], refuse: [{ id: "i" }], look: none } },
  { id: "Allowance, benchmark", file: "experiments/allowance-bench/src/allowance.ts", def: SmallAllowance, ruleBy: "nobody", params: { units: 5 }, calls: { reserve: [{ units: 2 }, { units: 3 }], settle: [{ held: 2, cost: 1 }, { held: 2, cost: 4 }], left: none } },
  { ...sale(lab.Sale, "Sale, lab", "deploy/worker/src/objects.ts") },
  { id: "Budget, lab", file: "deploy/worker/src/objects.ts", def: lab.Budget, ruleBy: "comment", params: { cents: 5 }, rule: (s) => s.cents.value() + s.spent.value() === s.granted.value(), calls: { left: none, spend: [{ cents: 2 }, { cents: 3 }], refill: [{ cents: 1 }, { cents: 2 }] } },
  { id: "Budget, site", file: "site/src/snippets/budget.ts", def: site.Budget, ruleBy: "nobody", params: { cents: 5 }, calls: { left: none, spend: [{ cents: 2 }, { cents: 3 }], refill: [{}] }, ticks: [window] },
  { id: "OnePerUser, wrong", file: "site/src/snippets/one-per-user.ts", def: Wrong, wrong: true, ruleBy: "nobody", params: { tickets: 2 }, calls: { buy: ["u0", "u1"].map((user) => ({ user })) } },
  { id: "OnePerUser, right", file: "site/src/snippets/one-per-user.ts", def: Right, ruleBy: "nobody", params: { tickets: 2 }, calls: { buy: ["u0", "u1", "u2"].map((user) => ({ user })) } },
  {
    id: "Playground", file: "site/src/snippets/playground.ts", def: Playground, ruleBy: "nobody", params: { stock: 2 },
    calls: { like: [{ by: 1 }], watch: [{ viewers: 2 }, { viewers: 3 }], tag: [{ tag: "x" }], note: [{ text: "n" }], vote: [{ option: "a" }], take: [{ n: 1 }, { n: 2 }], refund: [{ n: 1 }], rename: [{ title: "a" }, { title: "b" }], toggle: [{ id: "t0" }, { id: "t1" }], remove: [{ id: "t0" }] },
    depth: 3, budget: 120, branches: 1200,
  },
  { id: "Poll", file: "site/src/snippets/poll.ts", def: Poll, ruleBy: "nobody", params: undefined, calls: { tally: none, vote: [{ option: "a" }, { option: "b" }], closeNow: none, closeExact: none } },
  { id: "Checkout", file: "site/src/snippets/checkout.ts", def: Checkout, ruleBy: "nobody", params: { seats: 2, credit: 5 }, calls: { left: none, buy: [{ cents: 2 }, { cents: 3 }] } },
  { id: "Shop v1", file: "site/src/snippets/versions.ts", def: ShopV1, ruleBy: "nobody", params: undefined, calls: { order: none } },
  { id: "Shop v2", file: "site/src/snippets/versions.ts", def: ShopV2, ruleBy: "nobody", params: undefined, calls: { order: none, gift: none } },
  { id: "Shop v3", file: "site/src/snippets/versions.ts", def: ShopV3, ruleBy: "nobody", params: undefined, calls: { order: none, gift: none } },
  {
    id: "SpendBudget", file: "reviews/round2/spend-budget.ts", def: SpendBudget, ruleBy: "nobody", params: { cents: 6 },
    calls: { left: none, spend: [{ cents: 2 }], hold: [{ id: "h", cents: 3, ttlMs: 10_000 }, { id: "g", cents: 2, ttlMs: 10_000 }], settle: [{ id: "h", used: 1 }, { id: "h", used: 2 }, { id: "g", used: 1 }], sweep: [{}], refill: [{}] },
    ticks: [window], budget: 200, branches: 1200,
  },
  {
    id: "TripDoc", file: "reviews/round2/trip-doc.ts", def: TripDoc, ruleBy: "nobody", params: { title: "t" },
    calls: { page: [{ me: "a" }], heartbeat: [{ me: "a" }], comment: [{ by: "a", text: "c" }], vote: [{ me: "a", place: "p" }, { me: "b", place: "p" }], addTodo: [{ id: "i", text: "x", by: "a" }, { id: "i", text: "y", by: "b" }, { id: "j", text: "x", by: "a" }], tick: [{ id: "i" }], removeTodo: [{ id: "i" }], rename: [{ title: "u", expect: "t" }, { title: "v", expect: "t" }], lock: none },
    depth: 3, budget: 120, branches: 1200,
  },
];
