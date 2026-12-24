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
- `SYNTHESIS.md`: summary of the first round of research
- `research/prior-art.md`: prior-art map (Anna, Hydro/CALM, CRDTs, Orleans, Calvin, ...)
- `experiments/elastic-prototype/`: single-machine Rust prototype, plus a small kernel in Blood
- `experiments/simulation/`: discrete-event simulation across five regions
