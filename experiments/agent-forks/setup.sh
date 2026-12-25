#!/bin/sh
# Puts the runtime at one pinned commit into build/ (ignored by git) and applies each-quantity.patch to that copy.
set -eu
cd "$(dirname "$0")"
REV=5a8b2b5
rm -rf build && mkdir -p build
git -C "$(git rev-parse --show-toplevel)" archive "$REV" runtime examples | tar -x -C build
[ "${1:-}" = "--bare" ] || patch -s -p1 -d build < each-quantity.patch
echo "ok: build/runtime is $REV$([ "${1:-}" = "--bare" ] || echo ' + each-quantity.patch')"
