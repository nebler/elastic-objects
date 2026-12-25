#!/bin/sh
# Written after the runs. (1) One small defect at a time in the plain reference solutions: does the check notice?
# (2) The 16 plain objects of the subjects on 300 faulty seeds instead of 30.   usage: sensitivity.sh defects|seeds
cd "$(dirname "$0")/.." && mkdir -p build
if [ "$1" = defects ]; then
  rm -rf build/mut
  mut() { # name, file, tasks, sed script
    mkdir -p "build/mut/$1"; cp reference/plain/*.ts "build/mut/$1/"; sed -i.bak "$4" "build/mut/$1/$2"
    cmp -s "reference/plain/$2" "build/mut/$1/$2" && echo "$1 does not apply" >&2
    for t in $3; do echo "$1-$t build/mut/$1/$t.ts $t"; done; }
  { mut no-keys lib.ts "bakery garage tipjar callsigns poll badges" 's/if (key !== undefined \&\& Object.hasOwn(own.done, key)) return own.done\[key\];//'
    mut answer-before-disk lib.ts "bakery steps garage raffle tipjar callsigns poll badges" 's/await node.kv.put("own", next);/void node.sleep(300).then(() => node.kv.put("own", next));/'
    mut draw-without-the-silent raffle.ts raffle 's/c.pull(r))/c.pull(r).catch(() => c.rows[r] ?? { people: [], drawn: null }))/'
    mut draw-from-old-copies raffle.ts raffle 's/c.pull(r))/Promise.resolve(c.rows[r] ?? { people: [], drawn: null }))/'
    mut full-when-silent lib.ts "bakery garage" 's/c.rows\[r\] = await node.send(r, { need }, 1500);/try { c.rows[r] = await node.send(r, { need }, 1500); } catch {}/'
    mut swipe-from-copy badges.ts badges 's/{ active: (s) => ({ badges: Object.keys(s) }) }, { swipe: \(.*\) });/{ active: (s) => ({ badges: Object.keys(s) }), swipe: \1 });/'
  } > build/mut.list
  nice -n 10 xargs -P 2 -L 1 sh -c 'echo "$0: $(node --import tsx checks/run.ts "$1" --task "$2" --kit plain | cut -c1-170 | head -3 | tr "\n" " ")"' < build/mut.list
else
  for d in subjects/A/*; do echo "$(basename $d) $d/object.ts"; done | nice -n 10 xargs -P 2 -L 1 sh -c 'echo "$0: $(node --import tsx checks/run.ts "$1" --task "${0%-*}" --kit plain --calm 1 --faulty 300 | cut -c1-250 | tr "\n" " ")"'
fi
