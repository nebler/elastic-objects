#!/bin/sh
# Every run behind results/, one at a time, most important first. START=n skips to step n.
set -e
b() { nice -n 10 npx tsx src/bench.ts "$1"; }
export SYSTEMS RATES DEMAND SEEDS
SEEDS=3
START=${START:-1}
if [ "$START" -le 1 ]; then
  SYSTEMS=both,"fast elastic","fast both",parts,mover,replicas,tuned,shipped RATES=3000 b game
  SYSTEMS=all RATES=300 b auction,promo,game,reactions,rate,presence
  SYSTEMS=tuned,mover,replicas,both,"fast elastic","fast both" RATES=3000 b reactions
  SYSTEMS=all RATES=3000 b auction
fi
if [ "$START" -le 2 ]; then
SYSTEMS=mover,both,tuned RATES=3000 b rate,credits
SYSTEMS=all RATES=10 b reactions,auction,rate,ad,game,presence,promo,credits,leaderboard
fi
if [ "$START" -le 3 ]; then
for DEMAND in even stays; do
  SYSTEMS=mover,replicas,both RATES=300 b auction,game,promo
  SYSTEMS=both,parts,"fast both" RATES=3000 b game
  SEEDS=1 SYSTEMS=tuned RATES=300 b auction,game,promo
  SEEDS=1 SYSTEMS=shipped,"fast elastic","fast shipped" RATES=3000 b game
  SEEDS=3
done
unset DEMAND
fi
SYSTEMS=both,"fast both" RATES=3000 b presence,promo,ad
SYSTEMS=parts RATES=3000 b promo
SYSTEMS="fast both","fast mover" RATES=3000 b rate,credits
SEEDS=1 SYSTEMS="fast elastic" RATES=3000 b rate,credits,promo,ad
SEEDS=3 SYSTEMS=mover,replicas,both RATES=300 b ad,credits,leaderboard
SYSTEMS=mover,replicas RATES=3000 b credits,presence,promo,ad
SEEDS=1 SYSTEMS=mover,replicas,both,"fast both" RATES=3000 b leaderboard
SYSTEMS=tuned RATES=300 b ad,credits
SYSTEMS=tuned RATES=3000 b promo,ad
SYSTEMS="fast shipped" RATES=3000 b game
