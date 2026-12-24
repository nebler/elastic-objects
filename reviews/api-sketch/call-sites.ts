/** v2 at its call sites. Every `@ts-expect-error` is a mistake v1 accepts; tsc fails if one stops being an error. */
import { ElasticError, counter, defineElastic, each, elasticClient, explore, log, max, quantity, register, set, simulate, table } from "./elastic.js";
import { SwarmBoard } from "./swarm-board.js";
import { TicketSale } from "./ticket-sale.js";

declare const env: { TICKETS: unknown; BOARDS: unknown };
const equal = <A, B>(_: (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false) => {};

// ---- a Worker route ------------------------------------------------------------
export async function buy(req: { saleId: string; userId: string; region: string; idempotencyKey: string; attempt: number }): Promise<Response> {
  const sale = elasticClient(TicketSale, env.TICKETS).get(req.saleId, { region: req.region });
  try {
    const r = await sale.buy({ userId: req.userId }, { key: req.idempotencyKey, retry: req.attempt > 1 });
    return r.soldOut ? Response.json({ reason: "sold_out" }) : Response.json({ ticketId: r.ticketId });
  } catch (e) {
    if (e instanceof ElasticError && e.ran === "no") return new Response("busy, try again", { status: 503 });
    return new Response("retry with the same Idempotency-Key", { status: 502 });
  }
}

// ---- an agent ---------------------------------------------------------------------
export async function work(id: string, region: string) {
  const board = elasticClient(SwarmBoard, env.BOARDS).get("release-42", { region });
  const claim = await board.claimNext({ agent: id });
  if (!claim.won) return claim.reason;
  const { granted } = await board.reserve({ cents: 12 });
  const { looksNew } = await board.finding({ agent: id, area: claim.area, key: "f1" });
  await board.complete({ agent: id, taskId: claim.taskId, fence: claim.fence, refundCents: granted });
  return looksNew;
}

// ---- types arrive ------------------------------------------------------------------
export async function inference() {
  const sales = elasticClient(TicketSale, env.TICKETS);
  const sale = sales.get("x", { region: "eu" });
  equal<Awaited<ReturnType<typeof sale.buy>>, { readonly soldOut: true; readonly ticketId?: undefined } | { readonly soldOut: false; readonly ticketId: number }>(true);
  const { remaining } = await sale.stock();
  equal<typeof remaining, number>(true);

  // @ts-expect-error no such method
  await sale.bought({ userId: "ann" });
  // @ts-expect-error wrong argument name
  await sale.buy({ user: "ann" });
  // @ts-expect-error missing argument
  await sale.buy();
  // @ts-expect-error wrong creation parameter
  await sales.create("x", { ticket: 100 });
}

// ---- wrong classes do not compile -----------------------------------------------------
export const Wrong = defineElastic({
  name: "Wrong",
  state: { owner: register(""), votes: counter(), seats: table<string>(), best: max(), left: quantity(), tags: each(set<string>()), all: log<string>() },
  create(_s, _p: {}) {},
  methods: ({ read, merge, exclusive }) => ({
    // @ts-expect-error a read cannot write
    a: read((s) => s.votes.add(1)),
    // @ts-expect-error claiming is not a merge: register has no set here
    b: merge((s, { me }: { me: string }) => s.owner.set(me)),
    // @ts-expect-error nor has a table
    c: merge((s, { me }: { me: string }) => s.seats.set("12A", me)),
    // @ts-expect-error a plain exclusive sees votes late, so it only has peek()
    d: exclusive((s) => s.votes.value() > 900),
    e: exclusive({ sees: "acknowledged" }, (s) => s.votes.value() > 900),
    // @ts-expect-error an await would break the method's atomicity
    f: exclusive(async (s) => s.owner.value()),
    // @ts-expect-error `key` must name a string argument
    g: exclusive({ key: "seat" }, (s, { chair }: { chair: string }) => s.seats.get(chair)),
    // Compiles and is still wrong: a merge that decides from a peek(). `explore` is for this.
    h: merge((s, { me }: { me: string }) => { if (!s.all.peek().includes(me)) s.all.append(me); }),
  }),
});

// ---- a unit test in ten lines -----------------------------------------------------------
export async function testNeverOversells(assert: (ok: boolean) => void) {
  const w = simulate(TicketSale, { seed: 1 });
  await w.create("s", { tickets: 100 });
  const regions = ["us-east", "eu", "asia"];
  const out = await Promise.all(Array.from({ length: 150 }, (_, i) => w.get("s", { region: regions[i % 3]! }).buy({ userId: `u${i}` })));
  const ids = out.flatMap((r) => (r.soldOut ? [] : [r.ticketId]));
  assert(ids.length === 100 && new Set(ids).size === 100);
  assert((await w.exact("s")).sales.value().length === 100);
}
export const testRule = () =>
  explore(TicketSale, {
    params: { tickets: 5 },
    calls: { buy: (r) => ({ userId: `u${Math.floor(r() * 3)}` }), addTickets: () => ({ n: 1 }) },
    rule: (s) => s.sales.value().length + s.stock.value() === s.released.value(),
  });
