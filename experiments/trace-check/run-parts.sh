#!/usr/bin/env bash
# ./run-parts.sh OUT FROM N [flags]: N seeds in two processes, results in tmp/OUT.{1,2}.json
cd "$(dirname "$0")"; out=$1 from=$2 n=$3; shift 3; h=$(( n / 2 ))
for i in 1 2; do nice -n 10 node tmp/${BIN:-runs}.mjs $(( from + (i - 1) * h )) $h "$@" --json tmp/$out.$i.json 2> tmp/$out.$i.log & done; wait; cat tmp/$out.?.log
