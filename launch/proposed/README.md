<!-- Proposed root README. Not applied. Links are relative to the repository root, so they work only once this file is moved there. -->

# Elastic Objects

One stateful object in your code, run as several copies, each selling from its own share of a limited quantity.

> **Research prototype.** It has never run on deployed Durable Objects. It has no failover, and nobody uses it. The numbers here come from a simulator or from one laptop. AI agents wrote the code, the tests and the reviews. Do not keep data in it that you want back.

## The idea

One object is easy to reason about because there is only one. It is also one place that every call must reach. If you run two objects with ten tickets each, you sell twenty.

So the number is not copied. It is handed out:

| | Leader's pool | Berlin | Singapore | Sold |
|---|---|---|---|---|
| Start | 7, 8, 9 | 0, 1, 2, 3 | 4, 5, 6 | |
| Each sells three, without asking | 7, 8, 9 | 3 | | 0, 1, 2, 4, 5, 6 |
| Singapore borrows two | 9 | 3 | 7, 8 | 0, 1, 2, 4, 5, 6 |

You mark each method with what it may do:

| Kind | Runs on | For |
|---|---|---|
| `read` | a nearby copy; may be behind | "how many are left?" |
| `merge` | a nearby copy; only writes that commute | join a queue, buy from this copy's share |
| `exclusive` | the one leader, in order | claim a name, change the terms |

```ts
state: { stock: quantity(), sales: log<Sale>() },
buy: merge((s, { userId }: { userId: string }) => {
  const ticket = s.stock.take(1);            // from this copy's share; asks the leader only if it is empty
  if (!ticket) return { soldOut: true };
  s.sales.append({ ticketId: ticket.first, userId });
  return { soldOut: false, ticketId: ticket.first };
}),
```

## Try it

Needs Node 24. No account.

```sh
git clone https://github.com/nebler/elastic-objects && cd elastic-objects/runtime
npm ci
npx vitest run --project sim examples/quick-start     # 150 buyers in five simulated regions, 100 tickets
```

Then change [`ticket-sale.ts`](runtime/examples/quick-start/ticket-sale.ts) and try to sell a ticket twice. A run repeats from its seed. **A seed or a sequence of calls that breaks a promise in [CONTRACT.md](runtime/CONTRACT.md) is the best issue you can open.**

## What broke

"Never oversells" was false three times:

- a lost reply left a returned ticket in two places ([review](REVIEW.md), finding 1);
- a late duplicate put sold tickets back into the pool ([limits study](experiments/limits/BUGS.md), B9);
- `addTickets(-5)`, then `+5`, issued five numbers again ([API review](reviews/api-and-primitive.md), finding 1).

These are fixed, each with a test. One study and six reviews were made, and every one found defects. The last is [round 3](reviews/round3.md).

## When not to use it

- **One object keeps up.** Use one object. That is most applications.
- **The state splits into independent keys.** Split it.
- **Most calls need strict order,** or the item is unique, like seat 12A. One leader does all that work, and copies do not help.
- **A rule spans several objects,** or you need queries. Use a database.
- **Most sales happen in the last 1% of the stock.** In simulation, shares were slower there than one leader.
- **You run on the JVM.** Look at [Akka](https://doc.akka.io/concepts/multi-region.html) first. It has regional reads, a primary that moves, and replicated writes.

## What the evidence is

| Question | Evidence | Kind |
|---|---|---|
| Does it keep its promises under faults? | 250 random runs on the final code, 271,000 acknowledged calls, none broken. The same harness noticed only 2 of 6 faults planted later; the others have their own tests | simulated |
| Do the copies share work correctly? | A sale at 800 requests/s: 796 answered against 193 for one object, no ticket sold twice. An object's capacity is a setting, so this is **not** a speedup ([results](demo/RESULTS.md)) | measured on one laptop, modelled capacity and distance |
| Does the core run elsewhere? | On a local Rivet engine, also with killed and frozen processes ([adapter](adapters/rivet/README.md)) | measured on one laptop, few runs |
| Real regions, latency, cost? | None | **not done** |
| Better than a fixed split or a central counter? | None | **not done** |
| Does anybody need it? | Nobody confirmed | **open** |

Known limits are listed in [round 3](reviews/round3.md#7-known-limits-for-the-readme).

## Where the ideas come from

Escrow transactions and [bounded counters](https://arxiv.org/abs/1503.09052) for the shares, [CRDTs](https://arxiv.org/abs/1410.2803) for the merges, [CALM](https://arxiv.org/abs/1901.01930) for the line between merge and exclusive, [Anna](https://github.com/hydro-project/anna) for copies of hot keys, and Akka for a primary that moves. The full comparison is in [research/landscape.md](research/landscape.md). The question that started the project came from the [Blood](https://github.com/anomalyco/blood) language; a small ticket kernel in Blood is in [`blood/`](blood/), and the runtime does not need it.

## Find your way

| To | Read |
|---|---|
| write an object | [runtime/README.md](runtime/README.md) |
| know what is promised | [runtime/CONTRACT.md](runtime/CONTRACT.md) |
| see where it stops working | [experiments/limits/RESULTS.md](experiments/limits/RESULTS.md) (an older build) |
| run the demo | [SHOWCASE.md](SHOWCASE.md) |
| see a second object | [examples/agent-swarm/](examples/agent-swarm/) |
| work on the code | [AGENTS.md](AGENTS.md) |

## Licence

[OWNER: choose one and add the file. Until then, nobody has permission to reuse this code.]
