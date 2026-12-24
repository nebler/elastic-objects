# Elastic Objects

A proposed third serverless primitive, alongside stateless Workers and Durable Objects.

An **elastic object** looks like one stateful object to your code. When it gets hot, the platform copies it across machines and regions on its own. To do that, each method is put in one of three groups:

- **read**: served from a nearby snapshot copy
- **merge**: commutative writes that run on any copy and are combined later (CRDT / lattice style)
- **exclusive**: run by a single leader, which migrates toward where those writes come from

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
- `experiments/`: the first prototype and simulation, and `experiments/limits/` (where the primitive stops working)
- `research/`: prior art, landscape, implementation notes, positioning, and the agentic-coding angle
- `REVIEW.md`: code review findings and their status
- `AGENTS.md`, `llms.txt`: guidance for AI coding agents working in this repo
- `reviews/`: independent reviews of the API and primitive, and of platform readiness
