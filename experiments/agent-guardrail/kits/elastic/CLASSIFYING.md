# Classifying a method

Start from the state. Pick a field for each thing the object knows:

- a fixed amount that is used up (tickets, cents, slots), where units are interchangeable → `quantity`
- something many callers add to, in any order → `counter`, `max`, `set`, `log`, or `each` of them per key
- something with one current value that callers replace or compete for → `register`, `table`

Then ask in this order and stop at the first yes.

1. **Does the method leave the state alone?** → `read`. It may see old data. If the caller cannot accept that, it is `exclusive`.
2. **Does it only add, raise, append, take or put, and may whatever it decides from a `peek()` be wrong?** → `merge`.
3. **Otherwise** → `exclusive`. Claims, unique names, compare-and-set, and "close when X" all belong here. If it decides from what merges wrote (votes, sales, heartbeats), add `sees: "acknowledged"`, or allow for the lag. `SwarmBoard` allows for it: its 30 s lease is far longer than the gossip delay.

The types refuse most wrong answers: a merge has no `set`, and a plain exclusive has no `value()` on what merges write. The word to look for in a review is `peek`. When unsure, choose `exclusive`. It costs latency; a wrong `merge` breaks a rule.

### Common mistakes

These still compile:

| Mistake | What goes wrong | Do instead |
|---|---|---|
| A merge that checks a `peek()` before it writes ("one per user", "only while open") | Two copies both say yes. `explore` finds it | `exclusive` |
| Counting calls that callers retry (`queue.add(1)`) | A client that repeats the call is counted twice | A key, or a running total with `max` |
| Showing a `peek()` as a fact ("you are the first") | Two callers are told the same | Call it a hint, or `exclusive` |
| `counter` for something that must not go below zero | Overspend | `quantity` |
| Money as floats | Copies can differ in the last digit | Whole cents |
| `quantity()` for cents without `typicalTake` | Copies borrow four cents at a time | `quantity({ typicalTake: 12 })` |
| Taking units and then answering "sorry" for another reason | The units are gone | `put` them back in the same method, or throw |
| `try { s.stock.take(n) } catch` | Nothing is hidden: the run is thrown away and repeated all the same | Test the result for null |
| Side effects or outer variables in a method | It may run more than once | Only use the handles |
| A timestamp or random id in the arguments of a keyed call | The retry is refused: the key covers the arguments | Leave it out, or use `ctx.now` |
| Changing the shape of a row or record | Old rows stay as they are | Accept both shapes, or add a field |
| Leaving out the type of a method's arguments (`(s, { id }) =>`) | They are `any`, at the caller too | Annotate them |
| Expecting something to happen by itself (a refill, an expiry) | An object has no timer | A method that a cron trigger or a caller runs |
| A log or `each` that is never cleaned up | State is copied whole to every copy | `dropWhile`, or rows in a `table` that are deleted |
