#!/bin/sh
# Judge every subject's final object, two at a time. Results: results/verdicts/
cd "$(dirname "$0")/.." && mkdir -p results/verdicts build
for d in subjects/*/*; do a=$(basename $(dirname $d)); r=$(basename $d); k=elastic; [ $a = A ] && k=plain; echo "$a-$r $d/object.ts ${r%-*} $k"; done |
nice -n 10 xargs -P 2 -L 1 sh -c 'node --import tsx checks/run.ts "$1" --task "$2" --kit "$3" --json "results/verdicts/$0.json" > "build/judge-$0.txt" 2>&1'
for f in build/judge-*.txt; do echo "$(basename $f .txt): $(cat $f)"; done
