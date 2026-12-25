# The contract

What an elastic object promises to its author and its callers. Anything not written here may change. Each reference names the test that backs the sentence; the [table](#tests) says where it is, and `test/contract.sim.test.ts` fails if one is missing.

"Tested" means in the deterministic simulator, in some cases also in local workerd. Nothing has been measured on deployed Durable Objects.

**Every call.** A method is one atomic step: it sees its own writes [own], and if it throws, nothing has happened [atomic]. Once a call has returned, its effect survives a crash of any node [durable]. A method is synchronous: an `async` one does not compile, and a returned promise fails the call [sync]. A method that takes units may run several times before one run counts, so it must have no effect outside its handles [rerun].

**Read.** Runs on a copy in the caller's region if there is one [route], and cannot write [types]. It sees everything done on that copy, and may miss recent writes made elsewhere [stale]. `ctx.stalenessMs` is an upper bound on the age of any write it misses [bound]; nothing keeps that bound small, and it grows while a copy is out of contact [grows]. A later read on another copy may show an older state [stale].

**Merge.** Runs on a copy in the caller's region if there is one [route], and waits for no other machine [local], with three exceptions: it takes units that are not there [local], it has a key without `first: true` [first], or the copy has just restarted [restarted] or runs older code than the leader [old], and forwards the call. Its handles offer only writes that commute [types], so all copies reach the same state once writes stop [converge], and each write counts once however often a message is lost or repeated [durable]. What it *decides* from a `peek()` may rest on old data. So a merge cannot enforce uniqueness, a limit, or "only while still open" [peek], and what it reports from a `peek()` is a hint [hint].

**Exclusive.** Runs on the leader, one at a time. All exclusive calls take effect in one order that respects real time, also while the leader moves [order]. `exclusive({ key: "taskId" }, ...)` promises that order only between calls with the same key [same key]; today one leader orders them all, but do not rely on it. The key must be a string argument [key]. It sees every earlier exclusive write [order], and merges late [late]. With `sees: "acknowledged"` it sees every write acknowledged before the call began, and does not run if a copy cannot be reached [late]; other copies go on accepting writes meanwhile, and the method may see some of those or none [concurrent]. While the leader cannot be reached the call fails within its deadline [deadline].

**Quantity.** Units taken never exceed units put, and no serial is given out twice, not even after a put [units]. `take(n)` returns `n` units or null [whole]. Null means that the leader asked everybody who holds units and could not collect `n` [whole]. If somebody who may hold units does not answer, the call fails with `ran: "no"` instead [silent]. Null can be early in three cases: units are on their way to a copy at that moment [under way], a merge elsewhere put them back and the leader has not heard yet [put], or the copy was told "none" less than `escrow.exhaustedBackoffMs` (100 ms) ago [backoff]. Units put by a merge can be taken on the same copy at once [put]; if that copy cannot tell the leader about them, the call fails with `ran: "no"` instead of saying null [refund]. Several quantities in one method move together or not at all [together]. A copy that is cut off keeps its units until it returns; with `escrow.leaseMs` it stops selling and "none left" can be said without it, but its units are not issued again unless it returns [lease].

**Idempotency keys.** Calls with the same key run at most once and get the same answer, whichever copy or leader they reach, across restarts and leader moves [once], also if the network delivers one message twice [twice]. The router itself repeats a call that has a key when the answer was lost, and never repeats an unkeyed write [router]. With `first: true` the nearest copy runs a merge at once; without it the leader runs it, and asks every copy about the key first [first]. If one does not answer, the result is `ran: "unknown"` and this attempt does not run [guess]. A key covers the method and the arguments: once the leader has heard of it, the same key with others is refused [args]. A key is kept for at least twice `opTimeoutMs`, which is longer than the router repeats a call; if there is no room for that, new keyed calls are refused as `overloaded` [room]. That is `ran: "no"`, except for a merge without `first: true`, which a copy may have run before; everything else goes on [full]. After that it is forgotten when `keys.ttlMs` is over or when there are more than `keys.max` [forget], and when the object is destroyed [life]. A retry after that runs again. The router never repeats a call into a new life of the object [one life].

**Errors.** A failed call throws an `ElasticError` with `code`, `ran` and `retryable` [errors]. `ran: "no"` means that nothing happened [stress]. `ran: "unknown"` means that it may have. If any attempt may have run, the answer is `unknown`, even if the last attempt certainly did not [doubt]. A call with a key and without `first: true` may have been sent before, so its answer is `no` only if the leader has looked the key up, or if there is no object; otherwise it is `unknown` [repeat]. `retryable` is true only if repeating the same call cannot do harm: it did not run, it is a read, or it has a key [retryable].

**Versions.** Fields and methods can be added in a rolling deploy without losing an acknowledged write [added]. A call to a new method that reaches older code fails with `unknown_op`, `ran: "no"` [new method]. To remove or rename a field, or to change a method's class, raise `version`, and list the field as `removed` or `renamed` [renamed] [class]. State with a field that is not accounted for is refused, also if a deploy skipped a version [skipped]. Until the leader is upgraded, newer copies keep back the writes it cannot store [added]; a copy older than its leader forwards every call [old]. A field never changes its kind under the same name: the old state is refused, not converted [kind]. Code that is older than the stored state refuses to start on it, and answers `ran: "no"` [rollback].

**Lifecycle.** `create` makes the object unless it exists, however often and from however many places it is called [create]. Bad parameters create nothing [params]. `destroy` removes the object and its data [destroy], and does not hit an object made after it had looked up which one to remove [late destroy]. Once `destroy` has returned, no call to the object is answered any more, whatever route the caller has [ghost]. The exceptions are the nodes that `destroy` lists as `silent`: it could not reach them, and what they accept until they are back is lost [silent nodes]. If the leader itself is silent, the copies in the published topology are stopped or listed [silent leader]; a copy that the leader started in the last moment may then be missing from the list [unseen]. `reset` ends the object as `destroy` does, with the same list, and makes a new one, which may answer before the old nodes have stopped [reset]. An idle object runs no timer and writes nothing [idle].

## Not promised

No transaction across objects. No session guarantee: read your own writes only on the same copy. No way to stop merges while an exclusive method runs. No protection for a call without a key if the network delivers it twice: that is two calls. No timer: nothing in an object happens unless somebody calls a method. No expiry for units a caller took and never used. No order between writes made on different copies.

## Tests

| ref | file in `test/` | test |
|---|---|---|
| own | v2.sim.test.ts | a method reads its own writes, and every copy ends up with all of them |
| atomic | round2.sim.test.ts | a handler that throws leaves state, tokens, mints, seq and journal alone |
| twice | round6.sim.test.ts | a keyed merge with first: true runs once, if the copy forwarded it the first time |
| repeat | round6.sim.test.ts | is not told 'did not run' either: that leader has not looked the key up |
| restarted | contract.sim.test.ts | a copy that has just restarted forwards a merge until it has heard from the leader |
| same key | contract.sim.test.ts | exclusive calls with one key are ordered, also from different regions |
| under way | contract.sim.test.ts | 'none left' can be early while units are on their way to a copy |
| retryable | contract.sim.test.ts | retryable is true only if the same call can be repeated without harm, whichever message is lost |
| unseen | contract.sim.test.ts | if the leader is silent, a copy that it had just started may be missing from the list of destroy |
| reset | contract.sim.test.ts | reset ends the old object like destroy, and starts a new one |
| durable | crash.sim.test.ts | holds every guarantee with a crash every ~300 ms and 3% of all messages lost |
| sync | round2.sim.test.ts | writing to state in place fails loudly, in every class of method |
| rerun | contract.sim.test.ts | a method that waits for units runs again, and one run counts |
| types | types.ts | 5: a read cannot write |
| route | round2.sim.test.ts | many slow routers ask it once each, and still learn of new copies and leaders |
| stale | contract.sim.test.ts | a read sees its own copy's writes, and may go back in time on another |
| bound | round2.sim.test.ts | a read is never older than it says, at any clock error, wherever the write was made |
| grows | contract.sim.test.ts | the staleness bound grows while a copy is out of contact |
| local | contract.sim.test.ts | a merge waits for nobody, a take waits only if units are missing |
| converge | round4.sim.test.ts | compaction at any moment loses and doubles nothing, under loss, late messages, crashes, moves and copies that come and go |
| peek | v2.sim.test.ts | explore finds a merge that decides from a peek, by pairs and by rule |
| hint | ../../examples/lib/classify.test.ts | nor of the swarm board; only `looksNew` is a guess, and reports may be repeated |
| order | sim.test.ts | exclusive ops stay linearizable across repeated migrations with ops in flight |
| key | v2.sim.test.ts | what the types forbid also fails at run time, and changes nothing |
| late | crash.sim.test.ts | sees every sale acknowledged before the call; a plain exclusive op may not |
| concurrent | contract.sim.test.ts | copies go on selling while a method that sees everything acknowledged runs |
| deadline | round2.sim.test.ts | a call into a node that hangs ends at its deadline, as unknown |
| units | v2.sim.test.ts | many takes and puts of two quantities under loss, crashes and leader moves: books balance and no serial repeats |
| whole | v2.sim.test.ts | two quantities in one method move together or not at all, each with its own serials |
| silent | round2.sim.test.ts | B4: buyers do not wait for a holder that hangs, and are not told a false sold out |
| stress | stress.sim.test.ts | every feature at once keeps every promise |
| put | v2.sim.test.ts | units put on a copy can be taken there at once, and elsewhere after the next gossip |
| together | v2.sim.test.ts | two quantities in one method move together or not at all, each with its own serials |
| backoff | round4.sim.test.ts | a copy that was told 'none left' says so for at most exhaustedBackoffMs more [Q1] |
| refund | round4.sim.test.ts | a refund that could not be reported is not answered with 'none left' where it was made [Q3] |
| lease | round3.sim.test.ts | a dead copy blocks 'sold out' only until its lease is over, with it; for ever without it |
| once | v2.sim.test.ts | with the router's own retries, keyed calls run exactly once under loss, crashes and leader moves |
| router | v2.sim.test.ts | the router repeats a keyed call after an ambiguous failure, and never an unkeyed write |
| guess | round2.sim.test.ts | a retry does not guess: if a copy that may have run it is silent, the answer is unknown |
| args | round3.sim.test.ts | a key belongs to one call: other arguments are refused, not answered with someone else's result |
| first | contract.sim.test.ts | with first: true the nearest copy runs a merge at once, without it the leader does after asking |
| full | contract.sim.test.ts | a full key table refuses calls with a new key, and nothing else |
| room | round4.sim.test.ts | a node that has no room for a key refuses the call instead of forgetting a young one [K8, P2] |
| one life | round4.sim.test.ts | one call never runs in two lives of an object [K6] |
| forget | round2.sim.test.ts | keys are forgotten after ttlMs, or when there are more than max |
| life | contract.sim.test.ts | a key belongs to one life of an object |
| errors | v2.sim.test.ts | starts with a copy everywhere, repeats exactly from its seed, and reports failures as ElasticError |
| doubt | v2.sim.test.ts | a later 'did not run' does not hide that an earlier attempt may have |
| added | round2.sim.test.ts | writes to a new field, acknowledged by an upgraded copy, survive an old leader, its checkpoints and a copy crash |
| new method | contract.sim.test.ts | a method can be added in a rolling deploy: until its node is upgraded a call to it says that it did not run |
| renamed | v2.sim.test.ts | a field is added, renamed and removed in a rolling deploy, and no acknowledged write is lost |
| class | round4.sim.test.ts | a keyed merge that a copy has not reported counts after the method became exclusive [K10] |
| skipped | round4.sim.test.ts | a deploy that skips a version does not lose a renamed field without a word [V1] |
| old | round3.sim.test.ts | an old copy does not join state of a newer version; it forwards |
| kind | v2.sim.test.ts | a field cannot change its kind under the same name: the old state is refused, not garbled |
| rollback | round3.sim.test.ts | old code refuses newer state however often it is asked |
| create | round2.sim.test.ts | racing creators make one object and lose no sale; a later create erases nothing |
| params | round2.sim.test.ts | bad creation parameters create nothing, and a bad reset keeps the old object |
| destroy | round2.sim.test.ts | destroy removes the object and its data, and a new one starts clean |
| late destroy | round3.sim.test.ts | a destroy that arrives late does not remove the object that was made since |
| ghost | contract.sim.test.ts | once destroy has returned, nobody is answered any more, not even through an old route |
| silent nodes | contract.sim.test.ts | destroy names the copies that it could not reach, and they stop once they can be |
| silent leader | round5.sim.test.ts | stops the copies even if the leader is down, and names what it could not stop |
| idle | round2.sim.test.ts | a cold object runs no timer and writes nothing |
