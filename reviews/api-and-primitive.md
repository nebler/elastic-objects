# Review V1: the primitive and its API

Reviewed at `ef58425`. "Probe N" refers to `reviews/api-sketch/probes.ts`: ten seeded simulator probes written for this review. "B3" and similar refer to `experiments/limits/BUGS.md`.

## Verdict

**The primitive is sound, but it is cut in the wrong place.** Three kinds of access to one identity (read anywhere, commuting writes anywhere, ordered writes at one leader) is a good minimal set. Escrow is not a fourth kind. It is a data type, a bounded number whose `take` can run anywhere. Treating it as a method class is why there is one pool per object, no refund and no useful "one per user".

**I would not publish the API.** It asks the author for distributed-systems work that a library can do (`join`, deltas, replica slots), checks none of it, and drops all types at the call site. Small, natural mistakes break the headline guarantee: `addTickets({n: -5})` followed by `addTickets({n: 5})` sells five tickets twice (probe 1).

The protocol underneath is in better shape than the API. The existing suites pass (runtime 52 simulator and 4 workerd tests, examples 14), and the fault work in `REVIEW.md` is careful. But those tests all use well-behaved handlers and arguments. The four critical findings all come from handler code or arguments that those tests never try.

The fix is a different surface on the same runtime: **state made of typed fields, and methods that receive handles which offer only what is safe where they run.** `reviews/api-sketch/` has the types and both example objects. It type-checks. It is not implemented.

## Findings

### Critical: ordinary author mistakes break the guarantees

**1. The "never oversells" guarantee depends on unvalidated arguments.** `mint(n)` adds `[minted, minted + n)` and then moves `minted` by `n` (`runtime/src/core/leader.ts:394`). A negative `n` adds nothing but moves the counter back, so the next mint reissues live serials.

- Probe 1: 20 tickets, then −5, then +5. 25 sales, 20 distinct tickets, and `auditSale` reports `ok: false`.
- The demo exposes this over HTTP: `Number(body.n ?? 100)` goes straight in (`demo/worker/src/index.ts:175`).

`take` has the same hole (`replica.ts:52`, `escrow.ts:52`). Probe 2 used an order object with `take: (a) => a.qty`:

| `qty` sent | result |
|---|---|
| missing | the order succeeds and takes 0 units |
| `-3` | the order succeeds and takes 0 units |
| `NaN` | succeeds with 0 units, **and the region cannot borrow again** |

After the one `NaN`, 193 of the next 200 orders from eu were told "sold out" while the leader's pool held 992 units. The `NaN` enters the copy's demand rate (`copy.ts:206`), then every later borrow size (`copy.ts:366`).

**2. A failed handler is not rolled back.** The runtime takes tokens before it calls the handler (`copy.ts:217`, `leader.ts:362`).

- Probe 3: ten orders whose handler throws lose 30 of 100 units for good, and `audit()` still says `consistent: true`.
- Probe 4: an exclusive op that mints and then throws keeps the mint.

The caller gets an ambiguous error, although the runtime knows exactly what happened.

**3. Writing state the Durable Object way loses acknowledged data.** An exclusive handler gets the live state object (`leader.ts:374`). `s.n++; return { result: s.n }` compiles and returns 1, 2, 3, 4, 5. After a leader restart the value is 0 (probe 4). This breaks the README's promise that an acknowledged op survives a restart. It is also the first thing someone coming from Durable Objects will write.

**4. `lattice.maxMap` and `lattice.union` drop some keys.** They test `k in into`, which is true for inherited names (`define.ts:114`, `:119`). Agents called `constructor` and `toString` report 500 tokens each, get `ok`, and nothing is stored (probe 5). These keys are usually user input.

### High: wrong for the long term

**5. State cannot change shape, and a rolling deploy loses acknowledged writes.** Nothing records a version.

- Probe 9a: adding one field to a stored object makes writes to it throw.
- Probe 9b: the author handles the missing field carefully, and the eu copy is deployed before the leader. Five acknowledged writes to the new field are gone after the next leader move, and `audit()` says `consistent: true`. The old leader's `join` ignored a field it did not know (`leader.ts:405`), and the handoff image was built from that state (`leader.ts:701`).

Moving a method from `merge` to `exclusive` has the same problem: during a rollout, old copies still run it locally. This cannot be fixed inside user-written `join` functions, which is the strongest argument for typed fields.

**6. A definition is a single object.** The directory is named after the definition (`client.ts:35`, `node.ts:156`), and there is no id. Two concerts need two definitions, or a copy of the definition with a changed `name` (probe 10), which works by accident. `reset(params)` is the only way to create an object, and it erases a live one. Calling it on every request to "make sure it exists" would restart the sale each time.

**7. Client retries run twice.** After a lost reply, ann's retry buys her a second ticket (probe 6). The runtime refuses to retry for her, which is right (`client.ts:104`), but gives her no way to do it safely. `examples/agent-swarm/agents.ts:137` shows where that leads: it retries `reserve` and accepts that it "only leaks budget".

**8. Nothing is typed at the call site.** `defineElastic` returns `ElasticDef<S, P>`, which has already forgotten the method names (`define.ts:92`), so no client could recover them. Handler arguments are `any`. `api-sketch/v1-call-sites.ts` compiles with a method that does not exist, a region called "mars", a misspelled argument and a misspelled reset parameter.

**9. Wrong merges are easy to write and pass their tests.** See [The unchecked class](#the-unchecked-class).

**10. Errors do not say whether the op ran.** `reason: "error"` covers a lost reply (may have run), a refused `fresh` op (did not run; only the prose in `detail` says so, `leader.ts:354`), an unknown method, a missing object and a handler bug. `call` returns an `Outcome`, while `sequence` can throw. Exclusive results are wrapped as `{ result, seq }` and others are not (`leader.ts:381`).

### Medium: missing from the primitive

| Gap | Judgment |
|---|---|
| Per-key exclusivity | **Reserve it now.** Publishing "exclusive ops are totally ordered", and returning `seq`, promises an order that later has to be broken. One leader is already a valid implementation of a weaker promise |
| Refunds and refills | **Now.** `put(n)` commutes, so it can run on any copy. Today it needs an exclusive op and `ctx.mint` |
| Several pools | **Now**, free once a pool is a field |
| Large takes | **Now** (B3). "Exhausted" should mean the object could not gather `n`, not that a copy asked twice |
| Read your own writes | **Soon.** 96% of immediate reloads miss an exclusive write, and totals go down in 32% of reloads with several copies (`experiments/limits/RESULTS.md` §6). A session that sticks to the copy it wrote to, and carries the leader version it saw, is enough |
| Freeze ("close the poll and publish the count") | **Soon.** `fresh` counts every earlier vote, but 240–280 later ones are still accepted (`RESULTS.md` §3). It needs copies to hold merges until the op is done |
| Reservations that expire | **Later, but important.** Confirm, cancel and expiry must compete in one place. The copy that issued the hold is the natural one |
| Causal consistency | **Probably already there, per copy.** Each copy applies a prefix of the leader's log plus its own writes, and a method's delta is joined whole. This is from reading `leader.gossip`; I did not test it. Test it, then promise it |
| Transactions across objects | **Leave out.** Say so, and point to a workflow with idempotency keys |
| Epochs, topology, `moveLeader`, `sequence` | **Hide them.** Epochs serve only `reset`. `sequence` reads like a transaction, but other ops can interleave and its placement depends on how many steps are exclusive (`client.ts:122`) |

## 1. The primitive

### Is escrow redundant?

As a consistency class, yes. A bounded counter is a merge over single-writer slots ("rights I gave to copy j", "units I spent"), plus an exclusive grant. That is the known construction (Balegas et al., cited in `research/landscape.md`).

As runtime support, no. A plain v1 merge cannot do it, because it returns nothing, cannot wait for a borrow, and has no hook to hand rights back when its copy retires. So the runtime must know about it, but as a *field*:

- An object can have several.
- `take` and `put` can be combined with other writes in one method.
- The method decides what "none left" means.

### Against the alternatives

| System | What it shows |
|---|---|
| Akka SDK | The closest API. The return type (`ReadOnlyEffect<T>` or `Effect<T>`) picks the route, checked at compile time. v1 is behind on this. Elastic objects add merges and bounded quantities on the *same* entity. `research/landscape.md` could not verify that Akka combines active-active writes with primary handoff on one entity |
| RedBlue | Its blue and red are this project's merge and exclusive. Its important rule is that a blue op must also preserve the *invariant*, not only commute. v1 documents commutativity only |
| Indigo | Has reservations beyond bounded numbers, including per-key rights. That is the missing per-key exclusive |
| CRDT libraries | Compose ready-made types and never ask the user for a join. v2 copies this |
| Durable Objects | Mutate, await, use SQL: familiar and total. The price is one location and one thread. v2 should feel like this inside a method |
| Orleans | Identity first: `GetGrain(id)`, then typed method calls. v1 has neither |

### Object or field?

**For a field inside a Durable Object:** most apps need one hot number next to ordinary state, adoption is one line, and SQL stays available.

**For a whole object:** callers must reach a nearby copy *without* going through the Durable Object, or the latency gain is gone. So the field needs its own address, router, leader and access rules anyway. Worse, `buy` takes stock *and* records the sale. If only the stock is elastic, that atomic step is lost.

**My pick:** the object stays the unit of identity, atomicity and leadership. The *field* becomes the unit of merge rules, and later the *key* the unit of exclusivity. A one-field object then serves the other camp: an ordinary Durable Object can call an elastic `likes` object through the client.

### The unchecked class

A wrong label is the worst kind of bug here: silent, only under load, and only once copies exist. `{ n: s.n + 1 }` declared as a merge passes the obvious unit test (five likes from five regions give 5), because a cold object has no copies. Under load, 500 acknowledged likes add 100 (probe 7).

`examples/lib/classify.ts` helps, but has two blind spots (probe 8):

- It only runs a method against *itself*. Two merges that break each other's rule both pass as "merge". `define.ts:9` says a merge must commute with everything.
- An op declared `escrow` is always confirmed as escrow (`classify.ts:124`). A "one per user" check inside it was broken in 1,966 of 2,000 hostile pairs (`RESULTS.md` §3). The checker finds the conflict and mentions it only in the `why` text.

Cheapest credible safety net, in order:

1. **Types.** If a merge handle has no `set`, labelling a claim as a merge does not compile. This removes wrong joins, wrong deltas and most wrong labels at no runtime cost.
2. **A visible name for the rest.** A merge that decides from `s.votes.peek()` is still possible. The word tells the reader where to look.
3. **A pairwise explorer in the package.** It runs random calls from *all* methods on separated copies and checks the author's own rule. It must start with copies everywhere.
4. **Blood's effects** would prove that reads are pure. They cannot prove commutativity, as `blood/ticket_sale.blood` itself says, so they add little over step 1.

## 2. The contract I would publish

Today it is spread over the README, `AGENTS.md`, `REVIEW.md` and `RESULTS.md`, and they disagree. This is the target text.

**Every call.** A method sees and writes state as one atomic step. If it throws, nothing happened. Once a call returns, its effect survives the restart of any machine. A failed call says `ran: "no"` or `ran: "unknown"`. Repeating it as a retry, with the same key and within the retention window, never runs it twice; if that cannot be guaranteed, the answer is `unknown` again.

> *Not met:* rollback (probes 3, 4), durability of mutated state (probe 4), `ran` (finding 10), keys (probe 6).

**Read.** Runs on a nearby copy and changes nothing. It sees a state the object really passed through, plus this copy's own writes. It may miss recent writes made elsewhere, typically up to half a second, and with no upper bound while a region is cut off. Without a session, a later read may show an older state.

> *Not met:* the README calls this "bounded staleness". `maxStalenessMs` does not bound it (B6), `stalenessMs` is off by the clock error (B5), and a stale read is served after a short wait anyway (`copy.ts:195`). Promise "time since last sync" instead.

**Merge.** Runs on a nearby copy at once. Its writes reach every copy exactly once, in no particular order relative to other copies' writes. All copies reach the same state when writes stop. Anything it *decides* from the state may be based on old data, so a merge cannot enforce uniqueness, a limit or "only if still open".

> *Not met:* exactly once and convergence hold only if the author's `join` and delta are right (probe 7), all nodes run the same version (probe 9b), and keys avoid inherited names (probe 5).

**Exclusive.** Runs on the leader, one at a time. Two exclusive calls take effect in one order that respects real time, unless both name different keys. It sees every earlier exclusive write. It sees merges and takes late, unless it asks for `acknowledged` (all writes acknowledged before the call began) or `everything` (also none accepted until it finishes). Only one region can serve it, so it fails while that region is unreachable.

> *Not met:* ordering holds, including across leader moves; the tests cover it well. `everything` does not exist. "Fails" can be "hangs", because calls have no deadline (B4).

**Quantity (escrow).** Units taken never exceed units put. No unit is given out twice. `take(n)` returns `n` units or none. "None" means the object looked everywhere it could reach and did not find `n` free. If it could not look everywhere, the call fails with `ran: "no"`. Units lent to a cut-off region stay there until it returns.

> *Not met:* the first two break on a negative mint (probe 1). "None" can be wrong: 27% of refusals in the last 1% of a sale (`RESULTS.md` §2), and indefinitely for large takes (B3) or after a `NaN` (probe 2).

## 3. The v2 API

### Defining

```ts
// v1: 58 lines of code. The part that matters:
join(a, b) { a.total = Math.max(a.total, b.total); lattice.maxMap(a.soldBy, b.soldBy); /* two more */ return a; },
escrow: { total: ({ tickets }) => tickets, ops: { buy: {
  take: 1,
  apply: (s, { userId }: { userId: string }, [ticket], ctx) => {
    const n = (s.soldBy[ctx.replica] ?? 0) + 1;
    return { result: { ticketId: ticket! },
      delta: { ...empty(), soldBy: { [ctx.replica]: n }, sales: { [`${ctx.replica}#${n}`]: [ticket!, userId] } } };
  },
  exhausted: () => ({ soldOut: true }),
} } },

// v2: the whole object is 29 lines.
state: { stock: quantity(), released: register(0), sales: log<{ ticketId: number; userId: string }>(), queue: counter() },
buy: merge((s, { userId }: { userId: string }) => {
  const ticket = s.stock.take(1);
  if (!ticket) return { soldOut: true } as const;
  s.sales.append({ ticketId: ticket.first, userId });
  return { soldOut: false, ticketId: ticket.first } as const;
}),
```

A field decides which operations each method class gets:

| field | read | merge | exclusive |
|---|---|---|---|
| `quantity` | `peek` | `peek`, `take`, `put` | same |
| `counter`, `max`, `set`, `log` | `peek` | `peek`, `add` / `raise` / `append` | same; exact `value()` only with `sees` |
| `register`, `table` | `peek` | `peek` only | `value` / `get`, `set`, `delete` |
| `each(field)` | one mergeable field per key; nests | | |

**One naming rule:** `value()` and `get()` are exact and exist only where they can be. `peek()` may be behind. So `exclusive((s) => s.votes.value() > 900)` does not compile, and `exclusive({ sees: "acknowledged" }, ...)` does.

```ts
claim:  exclusive({ key: "taskId" }, (s, { agent, taskId }: {...}, ctx) => ...)   // orders per task
report: exclusive({ sees: "everything" }, (s) => s.votes.value())                 // counts and freezes
```

### Calling

```ts
// v1
client ??= elasticClient(TicketSale, env.ELASTIC);
const out = await client.call(region, "buy", { userId });               // any string, unknown result
if (!out.ok) return fail(out.reason);                                   // did it run?
return (out.value as any).soldOut ? soldOut() : json((out.value as any).ticketId);

// v2
const sale = elasticClient(TicketSale, env.TICKETS).get(saleId, { region });
const r = await sale.buy({ userId }, { key, retry });                   // typed; throws ElasticError { ran }
return r.soldOut ? soldOut() : json(r.ticketId);
```

`create(id, params)` is idempotent, `destroy(id)` is separate, and `session(id, { token })` gives read-your-writes. Next to a plain Durable Object this is the same `get(id)` and `stub.method(args)`, and the methods still read like mutations.

### Testing

```ts
const w = simulate(TicketSale, { seed: 1 });          // a copy in every region from the start
await w.create("s", { tickets: 100 });
const out = await Promise.all(range(150).map((i) => w.get("s", { region: regions[i % 3] }).buy({ userId: `u${i}` })));
```

Ten lines works in v1 too, but tests nothing: without 10 ops/s from a region there are no copies.

### What the sketch proves, and what it does not

`tsc --noEmit` passes in `api-sketch/`. `call-sites.ts` holds 10 deliberate mistakes marked `@ts-expect-error`; I checked that each fails for the intended reason. Results, arguments and creation parameters are inferred from the definition to the call. `SwarmBoard` drops from 158 to 81 lines of code, and most of its 15 friction points are covered: 2, 3, 5, 6, 8, 9, 10, 11 and 12 go away once the design is built, 1 is reserved in the contract, and 4 comes later. Points 7, 13 and 14 are runtime work, and 15 was already fixed.

One behaviour differs: v1's `claim` answers "won" again to the agent that already holds the task, to survive retries. In v2 the key does that, so the sketch leaves it out. An agent that restarts and forgets its key would have to wait for its lease.

Nothing runs yet. Three mechanisms need building:

1. **Buffered methods.** Handles record writes, and the runtime commits them when the method returns. If a `take` is short, the attempt is discarded, the runtime borrows, and the method runs again. That is safe because methods are synchronous and touch only handles. It also gives rollback on throw and stops direct mutation. `take(args)` no longer has to be declared up front.
2. **Keys.** A first attempt costs no extra round trip: the copy stores the key with its result. A retry goes to the leader, which asks every copy for the key *and* tells it to refuse that key from now on. Then it returns the stored result or runs the call. If a copy does not answer, the result is `unknown`. Retries cost one round trip to the farthest copy. The caller, or our client, must mark a retry as one (`retry: true`); a reused key without that mark is only caught where the key is already known.
3. **Tagged state.** Each field is stored with its kind, so an old node can carry and merge a field its code does not know. This fixes probe 9b.

Costs to accept: no arbitrary lattices at first (offer a `custom({ join })` field later, checked by `explore`), method calls on handles instead of plain objects, and re-runs, so methods must not have side effects.

### Now or later

| Must change before anyone depends on v1 | Can wait |
|---|---|
| Object ids, `create` apart from `destroy` | Several leaders for keyed exclusives |
| Typed fields instead of `join` and deltas; field kinds stored with the state | `custom` fields |
| Weaker order promise for keyed exclusives; no `seq` in results | Holds that expire |
| Errors with `ran`; keys in the call signature and wire format | `sees: "everything"` |
| "Time since sync" instead of bounded staleness | Sessions (additive), argument schemas |
| Epoch, topology, `replica`, `mint` and `moveLeader` out of the public API | Blood front end |

## The five changes I would make first

1. **Validate quantities, and make handlers atomic.** `take` and `mint` accept only positive safe integers. Freeze the state passed to handlers. Return tokens and undo mints when a handler throws. Fix `in` in the lattice helpers. This is small, needs no redesign and closes findings 1–4.
2. **Typed fields and handles** (`api-sketch/elastic.ts`), replacing `join`, deltas, `ctx.replica` and the `escrow` block, with field kinds stored in the state.
3. **`get(id)` with typed stubs**, idempotent `create`, separate `destroy`, and only the client in the main export.
4. **Idempotency keys and `ran: "no" | "unknown"`**, so a retry is safe and an error is actionable.
5. **Publish the contract above, and ship the tests that enforce it:** `simulate` with copies everywhere, and `explore` over all pairs of methods.

## Reproduce

```sh
examples/node_modules/.bin/tsx reviews/api-sketch/probes.ts           # about a second, prints all ten probes
examples/node_modules/.bin/tsc --noEmit -p reviews/api-sketch         # v2 types, both objects, call sites
```

All probe numbers are simulated: one seed, default config, virtual time. I also re-ran the eight open bugs in `experiments/limits`; all eight still fail.
