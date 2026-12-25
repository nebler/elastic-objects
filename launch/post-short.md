<!-- Draft for the owner. Not published. Byline: [AUTHOR]. Same rules as post-long.md. -->

# Three ways our simulator sold the same ticket twice

One stateful object is easy to reason about, because there is only one. That is also its limit: one place, and for a Durable Object [about 1,000 requests per second](https://developers.cloudflare.com/durable-objects/platform/limits/). Run two objects with 12 tickets each, and you sell 24.

Elastic Objects is a prototype that runs several copies of one object. You mark each method as a **read** (any copy, may be old), a **merge** (any copy, the order does not matter) or an **exclusive** (one leader, one at a time). A limited quantity is not copied. It is handed out in shares: Berlin holds tickets 0 to 3, Singapore 4 to 6, the leader keeps 7 to 9. Each region sells what it holds and asks for more when it runs low.

The idea is old: databases call it escrow, and [bounded counters](https://arxiv.org/abs/1503.09052) did it between data centers. What I can add is how our version broke. All of this was in a simulator that loses and repeats messages.

1. **A lost reply.** Berlin returned ticket 3, the leader took it, and the reply was lost. Berlin assumed that nothing had happened and kept the ticket. It was sold twice. "No answer" does not mean "did not happen".
2. **A late duplicate.** The leader forgot which returns it had applied. An old message arrived again, and sold tickets went back into the pool.
3. **Minus five.** `addTickets(-5)`, then `addTickets(5)`, issued five numbers a second time. No network fault needed.

One study and six reviews each found defects. They are fixed, and listed in the repository. The final code then passed 250 random runs with crashes and lost messages. But when a reviewer broke six mechanisms on purpose, the same harness noticed only two; the other four needed tests of their own. The clean runs are evidence, not proof.

It is no use for everything. In simulation, with plenty of stock, a purchase took 5.7 ms at the median against 94 ms at a single leader. In the last 1% it took 132 ms against 90, and 27% of the "sold out" answers came too early. Calls that need strict order still go through one leader. If your data splits into independent keys, split it.

What it does not have:

- **A deployment.** It has run on one laptop, with modelled capacity and distance.
- **Failover.** If the leader's region is gone, exclusive calls wait for it.
- **Timers.** A budget does not refill by itself.
- **Users.**

Is it Akka? To a large part. [Akka](https://doc.akka.io/concepts/multi-region.html) has regional reads, a primary that moves and replicated writes. I did not find one shipped actor API that combines those with shares of a limited quantity and copies that follow demand. That only matters if somebody needs it.

The next test is a prepaid allowance spent from several regions, replayed against a central counter, a fixed split and an existing lease library. If the fixed split is as good, I will say so.

If you hand out quota, credits or stock in several regions, I would like to know what you do today. And if you like breaking protocols, a run repeats from its seed: [github.com/nebler/elastic-objects](https://github.com/nebler/elastic-objects).

*AI agents wrote the code, the tests, the reviews and the draft of this post, with one person directing them. Nobody outside the project has reviewed the runtime.*
