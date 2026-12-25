#!/bin/sh
# Builds build/ (ignored by git) from one pinned commit:
#   base   the runtime as it is
#   exp    with patches/experiment.patch: every variant, as knobs that are off by default
#   rec    with patches/runtime.patch: the recommended change
#   bench  the harness and traces of ../allowance-bench
set -eu
cd "$(dirname "$0")"
REV=0242e09
TOP="$(git rev-parse --show-toplevel)"
for d in base exp rec bench; do rm -rf "build/$d"; mkdir -p "build/$d"; done
git -C "$TOP" archive "$REV" runtime/src runtime/examples | tar -x -C build/base
git -C "$TOP" archive "$REV" runtime/src runtime/examples | tar -x -C build/exp
git -C "$TOP" archive "$REV" runtime | tar -x -C build/rec
git -C "$TOP" archive "$REV" experiments/allowance-bench/src experiments/allowance-bench/traces | tar -x -C build/bench --strip-components 2
cp traces/*.json build/bench/traces/
patch -s -p1 -d build/exp < patches/experiment.patch
patch -s -p1 -d build/rec < patches/runtime.patch
node halves.mjs
echo "ok: build/ is at $REV"
