#!/usr/bin/env bash
# ./run.sh design | holes | fix | fix-large | bounded | defects     One part, into results/.
# Without an argument: all of them, one after the other. Build first with ./build.sh.
cd "$(dirname "${BASH_SOURCE[0]}")"
mkdir -p results
export CAP_MB="${CAP_MB:-3700}"
part() {
  case "$1" in
    design) # the protocol without the end of a life: must be proved
      export MAX=4500000
      for r in writes2 writes2x3 returns writes3 writes3x2 ballots4 rivals rivals2 reads reads2 units units2 mark mark2; do ./check.sh $r; done
      ./check.sh reset # without a fence: the election of the new leader stops the old writes
      TWIN_WAIT=1 ./check.sh twins
      ./check.sh returns StaleSync ;;
    holes) # must fail: shortest traces, with the vaults numbered
      export FOLD=0 MAX=1500000
      for r in destroy destroy-reads destroy-copy create; do ./check.sh $r; done
      for r in destroy-reads destroy-copy; do ./check.sh $r None Epoch; done
      ./check.sh destroy-copy None EpochAndLease
      FOLD=1 ./check.sh reset-copy None Census
      ./check.sh twins
      ./check.sh writes2 SaysNo
      STRICT=1 ./check.sh destroy None CensusFirst ;;
    fix)
      export MAX=5500000
      for r in destroy destroy-reads destroy-copy reset reset-copy2 reset-reads2; do ./check.sh $r None CensusFirst; done ;;
    fix-large) MAX=5500000 ./check.sh create None CensusFirst ;;
    bounded) # too large to finish
      export MAX=2500000
      for r in destroy-all reset-copy reset-reads; do ./check.sh $r None CensusFirst; done ;;
    defects) ./defects.sh ;;
  esac > "results/$1.txt" 2>&1
  grep -v '^  ' "results/$1.txt"
}
if [ $# -gt 0 ]; then part "$1"; else for p in design holes fix fix-large bounded defects; do echo "# $p"; part $p; done; fi
