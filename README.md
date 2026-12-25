# Elastic Objects

A proposed third serverless primitive, alongside stateless Workers and Durable Objects.

An **elastic object** looks like one stateful object to your code. When it gets hot, the platform copies it across machines and regions on its own. To do that, each method is put in one of three groups:

- **read**: served from a nearby snapshot copy
- **merge**: commutative writes that run on any copy and are combined later (CRDT / lattice style)
- **exclusive**: run by a single leader, which migrates toward where those writes come from

```ts
state: { stock: quantity(), sales: log<Sale>(), owner: register("") },
buy: merge((s, { userId }) => {
  const ticket = s.stock.take(1);                 // from this copy's share: no round trip, never oversold
  if (!ticket) return { soldOut: true };
  s.sales.append({ ticketId: ticket.first, userId });
  return { soldOut: false, ticketId: ticket.first };
}),

await sales.get("show-7", { region }).buy({ userId }, { key });   // typed, and safe to retry
```

The state is made of typed fields, and a method can only do what is safe where it runs. See [runtime/README.md](runtime/README.md) and [runtime/CONTRACT.md](runtime/CONTRACT.md).

The ideas come from the [Blood](https://github.com/anomalyco/blood) language. Its typed effects and value semantics let the compiler check how each method touches state.

## Status
Research prototype. Nothing here is production-ready.

## Layout
- `SHOWCASE.md`: the 90-second flash-sale showcase and how to run it (`cd demo && npm run showcase`)
- `runtime/`: the TypeScript runtime on Cloudflare Durable Objects, with a deterministic simulator
- `demo/`: the flash-sale demo (Worker, dashboard, load generator, recorded story)
- `examples/agent-swarm/`: a shared board and budget for fleets of coding agents
- `adapters/rivet/`: the same core running on Rivet Actors
- `blood/`: the ticket logic in Blood, compiled to WebAssembly
- `site/`: the documentation site (Astro)
- `experiments/`: the first prototype and simulation, and `experiments/limits/` (where the primitive stops working); also the round-two studies: `atlas/` (nine workloads against the simplest alternative), `tails/`, `adaptive/`, `ownership/` and `blood-failover/`; and the round-four studies: `atlas-controls/` (the same workloads against a moving writer with read copies), `agent-guardrail/`, `conflict-table/`, `agent-forks/`, `see-more/` and `trace-check/`
- `research/`: prior art, landscape, implementation notes, positioning, and the agentic-coding angle
- `REVIEW.md`: code review findings and their status
- `AGENTS.md`, `llms.txt`: guidance for AI coding agents working in this repo
- `reviews/`: independent reviews of the API and primitive, and of platform readiness
- `research/revival/`: twelve surveys of earlier distributed-systems ideas that failed or were never adopted, and whether code-writing agents change that, with an audit of the first ten (`audit.md`); `research/relatives.md` reads the nearest relatives in full; `research/db/research.sqlite` holds every study and prior-art entry in a form you can query
- `PLAN.md`: the prioritised plan for what to do next, with the evidence in `plan/`
