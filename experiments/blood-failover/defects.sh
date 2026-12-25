#!/usr/bin/env bash
# Break one rule at a time, and see whether the explorer notices. Vaults are kept apart, so traces name them.
cd "$(dirname "${BASH_SOURCE[0]}")"
export FOLD=0 MAX="${MAX:-1500000}"
while read -r bug scenarios; do
  for s in $scenarios; do f=0; [ "$s" = ballots4 ] && f=1; FOLD=$f ./check.sh "$s" "$bug" | grep -v "peak memory\|later leader"; done
done <<'LIST'
SaysNo writes2
NoFence writes2
ForgetsPromise writes2
TakesGap writes2
AppendsToOld writes2
AnyTable writes2
LongestTable writes3x2
TrustsOld ballots4
OneVault writes2
AckEarly writes2
KeyBlind writes2
GrantEarly units
ReturnAckEarly units
PutBack units
NoLease reads
IgnoresLease reads
ForgetsLease reads
SlowClock reads
OldRelease reads
LateReply reads
OldConfirm reads
SendEarly mark
MarkAfter mark
RefundsAll mark
LIST
FENCE=CensusFirst
for b in EpochBlind KeepsOldLife; do ./check.sh reset "$b" CensusFirst | grep -v "peak memory\|later leader"; done
