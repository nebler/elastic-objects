/**
 * Hand-written mutants that the stress harness does not kill, and why. "Second
 * line": another mechanism holds the promise as well, so nothing goes wrong
 * without this one. "Gap": something can go wrong, and the harness needs more
 * luck than its seeds have. Each gap has a direct test.
 */
export const survivors = {
  "old-grant-repeated": "second line: a copy asks for grant n + 1 only when grant n is on its disk, so nobody waits for the answer to an older request",
  "handoff-ignores-reset": "second line: finishHandoff looks again before it sends `activate`, and retires the successor",
  "successor-not-retired": "second line: the directory asks the sealed leader once more, which passes it on, and the successor's first message to the directory is rejected",
  "leader-key-ignored-after-gather": "second line: every copy that was asked about the key has promised not to run it, so no other answer can arrive",
  "nothing-held-back": "second line: the older leader refuses the delta, and the copy keeps it. It costs time: the other fields wait as well",
  "reused-key-dropped-first": "second line: since no key younger than `keepKeysMs` is dropped, a wrong place in the table only makes it look full",
  "second-answer-wins": "second line: a key has one answer unless it ran twice, which other mutants and checks cover",
  "compact-own-slots": "second line: the leader starts its slot again from zero, and nobody still has the old one, because the compacted state replaces every other",
  "held-lost": "gap: needs a crash in the milliseconds in which a held write is offered to a leader that has just been upgraded. Test: round6, \"survive a crash of the copy while it offers them\"",
  "merge-after-final": "gap: needs a merge that comes up in the milliseconds in which the final message of its copy is under way. Test: round6, \"is not run after the copy's final message\"",
  "lost-grant-waits": "gap: needs a borrow that fails three times and a copy that then stays without buyers. Test: round6, \"is fetched again even if nobody buys there\"",
  "late-repeat": "gap: needs a lost answer, a slow lookup and a forgotten key in one call. Test: round6, \"leave within opTimeoutMs\"",
  "outdated-read": "gap: needs a read that waits at the moment its copy hears of an upgraded leader. Test: round6, \"does not serve a read whose state is older than it says\"",
  "two-gossips-at-once": "gap: needs a second gossip that starts while the last one of a finishing copy is under way, and a lost message. Today only the internal `flush` message starts one. Test: two-gossips, \"a write survives if the last gossip of its copy is lost\"",
  "init-answer-needed": "gap: needs a lost answer to the first `init` and a leader that moves faster than the directory asks. Test: round6, \"does not wait for the answer of a leader that has published itself\"",
};
