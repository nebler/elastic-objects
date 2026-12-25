# Can the primitive sell a particular seat?

25 December 2026. Code, tests, limits and all tables: [`experiments/ownership/`](../experiments/ownership/). Numbers are **simulated** on the unmodified runtime (injected latency, modelled CPU of 1 ms per call), dollars are **modelled**, and buyers are synthetic.

## Verdict

**It works, and it is mostly sharding with extra steps.** Copies can own blocks of seats and sell them alone, safely. A "best available" hold then takes 6 ms at the median instead of 97. But five ordinary objects, one per region with a fixed share of the rows, also take 6 ms and need no new mechanism. A buyer who clicks one named seat gains nothing: 103 ms, against 96 through the leader. I would not add `slots()` to the runtime. Moving ownership paid off in two cases: demand that travels between regions, and table rows that one region uses many times in a row.

## 20,000 seats, five regions, front sections most wanted

**A**: every sale through the leader. **B**: one object per section. **S** (my addition): one object per region with fixed rows of every section, split as demand is. **O**: ownership, with the runtime's default borrow settings. Mean of two seeds; one at 3,000/s.

| buyers/s | | best seat p50 / p99, ms | named seat p50 / p99, ms | seats sold/s | 90% / 99% sold after | wrong "none left" | $ per 1,000 sold |
|---|---|---|---|---|---|---|---|
| 300 | A | 97 / 230 | 96 / 226 | 493 | 40 / 49 s | 0 | 0.0015 |
| | B | 95 / 2,613 | 91 / 213 | 487 | 41 / 50 s | 0 | 0.0067 |
| | S | 6 / 606 | 110 / 330 | 492 | 40 / 50 s | 0 | 0.0039 |
| | **O** | 6 / 607 | 103 / 400 | 493 | 40 / 49 s | 433 of 27,280 | 0.0020 |
| 1,000 | A | 1,007 / 1,212 | 1,006 / 1,212 | 477 | not reached | 0 | 0.0023 |
| | B | 97 / 5,306 | 91 / 215 | 1,379 | 16 / 27 s | 0 | 0.0092 |
| | S | 335 / 2,403 | 203 / 1,237 | 753 | 26 s / not reached | 0 | 0.0041 |
| | **O** | 68 / 3,190 | 209 / 2,089 | 968 | 21 / 30 s | 164 of 24,705 | 0.0021 |
| 3,000 | B | 100 / 6,029 | 95 / 399 | 1,918 | 12 s / not reached | 0 | 0.0099 |
| | **O** | 425 / 2,904 | 709 / 2,108 | 1,027 | 20 s / not reached | 45 of 15,314 | 0.0021 |

- **Flash sales belong to B.** Its 40 objects outrun five copies. With 20 copies, O reaches 1,781 seats/s.
- **The tail.** When a region's blocks are used up, a hold waits for other owners: 0.6 s at p99, against 0.23 s through the leader.
- **Cost.** O costs more than A and less than B and S. Much of B's and S's bill is asking object after object for "none left", which could be done better.
- **Wrong "none left".** 238 of the 433 were "the venue is full". Most come from repeating "none" for 100 ms, as `quantity` does; without that, 162 remain.
- **Regions with favourite sections of their own:** B, placed by somebody who knows the demand, serves a named seat in 6 ms. O needs 101, because blocks move only when a copy runs short.
- **A wave from region to region:** O wins. A named seat takes 14 ms, against 137 (S) and 86 (B).
- **Three and six regions** give the same picture.

## Is it safe?

As far as I could test, yes. In 320 random runs (lost, repeated and very late messages, crashes, leader moves, a region cut off, wrong clocks, retired copies) no seat was sold twice, none was lost, and each expired hold ended once. The checker noticed all seven mistakes I planted.

The transfer is simpler than for tokens. A block has a name, so its transfer is a *write*, "epoch 8 belongs to eu", and not a message. A lost reply only delays it (compare `REVIEW.md`, finding 1). One real defect turned up and is fixed: an old "hold" message restarted a hold that had ended, so a buyer told "expired" could still pay.

## Where it fails

- **Four together, across a boundary.** If a block is a whole row, groups never cross one. With half rows, 2,600 buyers were wrongly told that the venue is full (119 with whole rows), and 15% fewer seats were sold. Four *named* seats with two owners work: one owner first gets both blocks, then decides, for one more round trip.
- **A named seat that a far region owns** costs a trip to that region. Nothing can remove it: two regions cannot both promise one seat.
- **Fairness.** At 300/s every region was served equally (82 to 83%). At 1,000/s it was 78% in us-east and 93% in us-west, because each copy has its own queue. Through the leader it was 61 to 64% everywhere.
- **A region cut off** can sell what it owns, but that ran out fast: 89% of its calls failed (A and B: 100%, S: 71%). Its other seats are stranded, and nobody can say "none left". If its disk is lost, they can never be sold safely.

## API and invariants

```ts
state: { seats: slots({ block: 20, group: "section" }) },
methods: {
  best: owned((s, a: { section: string; n: number; id: string }) => s.seats.hold(a.id, { in: a.section, adjacent: a.n, forMs: 480_000 })), // seats, or null
  pay:  owned({ keys: "seats" }, (s, a: { seats: string[]; id: string }) => s.seats.at(a.seats).pay(a.id)),
}
```

`owned` would be a fourth class of method: it runs where the block is owned. `AGENTS.md` would gain:

1. A block has one owner per epoch. Only the owner decides about it and names the next one (the leader does so for a finished copy).
2. A transfer is durable at the giver before it leaves, and is never undone. It carries the seats, the running holds and the ended holds.
3. A seat has one decision per revision. Two different ones are a bug, never something to merge.
4. The end of a hold is written before anybody is told, by the owner's clock, and remembered for longer than a message can be under way.
5. A decision about several blocks waits until one node owns them all.
6. "None left" needs an answer about every block from its owner.

The runtime lacks a hook for "this copy is finished" and a way for copies to ask each other. The prototype imitates both.

## Rows of a table

**The same mechanism, with one row as the block.** Mean ms per exclusive call (one seed, 4,000 calls each):

| who calls a row | leader | owner by hash | first caller owns it | moves after 3 calls in a row | moves to every caller |
|---|---|---|---|---|---|
| one region | 111 | 154 | 8 | 8 | 8 |
| 30% from elsewhere | 112 | 155 | 87 | 57 | 89 |
| home changes every 20 calls | 111 | 144 | 97 | 22 | 13 |
| two regions in turn | 111 | 144 | 97 | 97 | 194 |
| any region (usernames) | 111 | 156 | 154 | 153 | 179 |

Moving after three calls in a row (the rule from SLOG) was never worse than a fixed first owner. Usernames have no locality, so ownership only slows them down. This fits better than seats: `exclusive({ key })` already promises order per key only, so callers would see no new API. The price is that such a method touches only its own row, and nothing reads all rows exactly.

## Recommendation

1. No `slots()`. For seats, document "one object per section".
2. If a user shows rows with strong locality (sessions, agent tasks, carts), try ownership behind `exclusive({ key })`.
3. Show general admission in the demo, not numbered seats.

**Not checked:** real Durable Objects, buyers or hold times (holds last 8 s here); message size, which the model does not charge and which favours O; more than one seed for most side cases; appointment slots.
