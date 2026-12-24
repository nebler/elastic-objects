#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
base=$(mktemp -d "$PWD/base.XXXXXX")
trap 'rm -rf "$base"' EXIT
if [ "${WORKTREE:-0}" = 1 ]; then
  mkdir "$base/runtime"
  cp -R ../../runtime/{src,test,package.json} "$base/runtime/"
else
  (cd ../.. && git archive b364c79 runtime/src runtime/test runtime/package.json) | tar -xf - -C "$base"
fi
ln -s "$PWD/../../runtime/node_modules" "$base/node_modules"
if [ -f probes.test.ts ]; then cp *.test.ts "$base/runtime/test/"; fi
if [ "${1:-}" = stress ]; then
  python3 stress.py "$base/runtime/test/stress.sim.test.ts"
  shift
  set -- stress.sim "$@"
fi
cd "$base/runtime"
if [ "${1:-}" = check ]; then
  node ../node_modules/typescript/bin/tsc --noEmit --strict --skipLibCheck --module es2022 --moduleResolution bundler --target es2022 --types node test/probes.test.ts
  exit
fi
if [ "${1:-}" = types ]; then
  cp ../../types.ts test/astra-types.ts
  node ../node_modules/typescript/bin/tsc --noEmit --strict --skipLibCheck --module es2022 --moduleResolution bundler --target es2022 --types node test/astra-types.ts
  exit
fi
if [ "$#" = 0 ]; then set -- probes; fi
node ../node_modules/vitest/vitest.mjs run --no-cache --maxWorkers=2 --testTimeout=60000000 "$@"
