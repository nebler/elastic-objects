#!/usr/bin/env bash
# Checks types/: the library and types/accepted must compile, and every file in
# types/rejected must be refused. Prints what the compiler says.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
. ./env.sh
work="$PWD/target/types" # git-ignored
fail=0
project() { # one throwaway package per case
  rm -rf "$work"; mkdir -p "$work"
  cp types/classes.blood types/sale.blood "$work"/
  printf 'Package { name: "types", src: ".", caps: [], test_caps: [.Clock] }\n' > "$work/package.blood"
}
project
echo "== library and sale"; (cd "$work" && "$BLOOD" test --dev)
for f in types/accepted/*.blood; do
  project; cp "$f" "$work/case.blood"; echo "== must compile: $(basename "$f" .blood)"
  (cd "$work" && "$BLOOD" check) || fail=1
done
for f in types/rejected/*.blood; do
  project; cp "$f" "$work/case.blood"; echo "== must be refused: $(basename "$f" .blood)"
  if (cd "$work" && "$BLOOD" check 2>&1); then echo "!! accepted"; fail=1; fi
done
exit $fail
