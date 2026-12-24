/**
 * Type tests: `npm run typecheck` runs them. Every `@ts-expect-error` is a
 * mistake that must not compile; tsc fails if one stops being an error.
 * The first ten are the ones of `reviews/api-sketch/call-sites.ts`.
 */
import { elasticClient } from "../src/cloudflare.js";
import { type Elastic, counter, defineElastic, each, log, max, quantity, register, set, table } from "../src/index.js";
import { explore } from "../src/testing.js";
import { TicketSale } from "../examples/ticket-sale.js";

declare const ns: DurableObjectNamespace;
const equal = <A, B>(_: (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false) => {};

export async function callSites() {
  const sales = elasticClient(TicketSale, ns);
  const sale = sales.get("x", { region: "eu" });
  equal<Awaited<ReturnType<typeof sale.buy>>, { readonly soldOut: true; readonly ticketId?: undefined } | { readonly soldOut: false; readonly ticketId: number }>(true);
  const { remaining } = await sale.stock();
  equal<typeof remaining, number>(true);
  equal<Awaited<ReturnType<typeof sale.join>>, void>(true);
  const audit = await sales.admin("x").audit();
  equal<NonNullable<typeof audit>["state"]["sales"], { value(): readonly Readonly<{ ticketId: number; userId: string }>[] }>(true);

  // @ts-expect-error 1: no such method
  await sale.bought({ userId: "ann" });
  // @ts-expect-error 2: wrong argument name
  await sale.buy({ user: "ann" });
  // @ts-expect-error 3: missing argument
  await sale.buy();
  // @ts-expect-error 4: wrong creation parameter
  await sales.create("x", { ticket: 100 });
  // @ts-expect-error a snapshot cannot be written to
  audit!.state.queue.add(1);
}

export const Wrong = defineElastic({
  name: "Wrong",
  state: { owner: register(""), votes: counter(), seats: table<string>(), best: max(), left: quantity(), tags: each(set<string>()), all: log<string>() },
  create(_s, _p: {}) {},
  methods: ({ read, merge, exclusive }) => ({
    // @ts-expect-error 5: a read cannot write
    a: read((s) => s.votes.add(1)),
    // @ts-expect-error 6: claiming is not a merge: register has no set here
    b: merge((s, { me }: { me: string }) => s.owner.set(me)),
    // @ts-expect-error 7: nor has a table
    c: merge((s, { me }: { me: string }) => s.seats.set("12A", me)),
    // @ts-expect-error 8: a plain exclusive sees votes late, so it only has peek()
    d: exclusive((s) => s.votes.value() > 900),
    e: exclusive({ sees: "acknowledged" }, (s) => s.votes.value() > 900),
    // @ts-expect-error 9: an await would break the method's atomicity
    f: exclusive(async (s) => s.owner.value()),
    // @ts-expect-error 10: `key` must name a string argument
    g: exclusive({ key: "seat" }, (s, { chair }: { chair: string }) => s.seats.get(chair)),
    // Compiles and is still wrong: a merge that decides from a peek(). `explore` is for this.
    h: merge((s, { me }: { me: string }) => { if (!s.all.peek().includes(me)) s.all.append(me); }),
    // @ts-expect-error a read cannot take
    i: read((s) => s.left.take(1)),
    // @ts-expect-error a merge does not see everything, so it has no value()
    j: merge((s) => s.left.value()),
    // @ts-expect-error a merge cannot take the exact value of a register either
    k: merge((s) => s.owner.value()),
    // @ts-expect-error state is not assigned to
    l: exclusive((s) => { s.owner = "me"; }),
    // @ts-expect-error a counter has no set: writes that overwrite each other are lost
    m: merge((s) => s.votes.set(3)),
    // @ts-expect-error what take() returned lives only in the method: return `first` or `count`
    n: merge((s) => s.left.take(2)),
    // @ts-expect-error not built: it needs copies to hold their merges
    o: exclusive({ sees: "everything" }, (s) => s.votes.value()),
  }),
});

/** Mistakes of review round 2. Each one is on a line of its own, so that one error cannot hide another. */
const r2 = { name: "R2", create() {}, state: { n: counter(), left: quantity(), rows: table<{ done: boolean }>(), order: register<string[]>([]), all: log<{ text: string }>() } };
export const Round2 = defineElastic({
  ...r2,
  methods: ({ read, merge, exclusive }) => ({
    // @ts-expect-error forgot to call peek
    a: read((s) => s.n.peek),
    // @ts-expect-error a handle is not a result
    b: read((s) => s.n),
    // @ts-expect-error nor inside a result
    c: read((s) => ({ votes: s.n })),
    // @ts-expect-error an iterator is not one either: spread it
    d: read((s) => s.rows.peekEntries()),
    // @ts-expect-error a stored row is not changed in place
    e: exclusive((s, { id }: { id: string }) => { s.rows.get(id)!.done = true; }),
    // @ts-expect-error nor is an array in a register
    f: exclusive((s) => { s.order.value().push("x"); }),
    // @ts-expect-error nor a record of a log
    g: merge((s) => { s.all.peek()[0]!.text = "x"; }),
    // @ts-expect-error take can return null
    h: merge((s) => s.left.take(1).first),
    // @ts-expect-error a merge cannot delete a row
    i: merge((s) => s.rows.delete("x")),
    // @ts-expect-error units are counted, not described
    j: merge((s) => s.left.put("5")),
    // @ts-expect-error `key` orders calls by a string
    k: exclusive({ key: "id" }, (_s, { id }: { id: number }) => id),
    // @ts-expect-error a method that sees everything has no key: it depends on all of them
    l: exclusive({ key: "id", sees: "acknowledged" }, (_s, { id }: { id: string }) => id),
    // @ts-expect-error only exclusive methods can drop records
    m: merge((s) => s.all.dropWhile(() => true)),
    // These are right.
    x: exclusive((s, { id }: { id: string }) => { const row = s.rows.get(id); if (row) s.rows.set(id, { ...row, done: true }); return row; }),
    y: exclusive((s) => { s.order.set([...s.order.value(), "x"]); return s.order.value(); }),
    z: read((s): { at: Date; seen: Set<string>; ids: string[]; none: null } => ({ at: new Date(s.n.peek()), seen: new Set(), ids: [], none: null })),
  }),
});
// @ts-expect-error forgot to call counter
defineElastic({ ...r2, state: { n: counter }, methods: () => ({}) });
// @ts-expect-error a method needs a class
defineElastic({ ...r2, methods: () => ({ a: () => 1 }) });
// @ts-expect-error a misspelled option
defineElastic({ name: "R2", create() {}, state: { n: counter() }, verison: 2, methods: () => ({}) });
export const round2Calls = async (s: ReturnType<typeof elasticClient<(typeof TicketSale)["state"], { tickets: number }, (typeof TicketSale)["methods"]>>) => {
  // @ts-expect-error the caller's region is not optional
  s.get("x");
  // @ts-expect-error a misspelled call option
  await s.get("x", { region: "eu" }).buy({ userId: "ann" }, { idempotencyKey: "k" });
  // @ts-expect-error creation parameters are not optional
  await s.create("x");
};

// @ts-expect-error one pool per key is not supported
each(quantity());
// @ts-expect-error a register per key is a table
each(register(0));

export const generators = () =>
  explore(TicketSale, {
    params: { tickets: 5 },
    // @ts-expect-error a generator must make the method's arguments
    calls: { buy: () => ({ user: "ann" }) },
  });

export const anyDefinition: Elastic[] = [TicketSale, Wrong];
