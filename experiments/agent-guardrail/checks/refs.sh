#!/bin/sh
# All reference and wrong solutions, two at a time. usage: checks/refs.sh [calm] [faulty]
cd "$(dirname "$0")/.." && mkdir -p build && rm -f build/ref-*
c=${1:-10} f=${2:-30}
for t in bakery steps garage raffle tipjar callsigns poll badges; do
  echo "$t plain reference/plain/$t.ts plain"; echo "$t elastic reference/elastic/$t.ts elastic"
  echo "$t bad reference/bad/$t.ts elastic"; echo "$t naive reference/naive.ts plain"
done | nice -n 10 xargs -P 2 -L 1 sh -c 'node --import tsx checks/run.ts "$2" --task "$0" --kit "$3" --calm '$c' --faulty '$f' --json build/ref-$1-$0.json > build/ref-$1-$0.txt 2>&1'
for w in plain elastic bad naive; do for t in bakery steps garage raffle tipjar callsigns poll badges; do echo "$w/$t: $(cat build/ref-$w-$t.txt)"; done; done
