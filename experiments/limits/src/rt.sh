#!/bin/sh
# Run the experiments against another copy of the runtime: sh src/rt.sh /path/to/runtime a2 a4
rt="$1"; shift
cfg=$(mktemp -t tsconfig).json
sed -e "s|\.\./\.\./runtime|$rt|g" tsconfig.json > "$cfg"
RUNTIME="$rt" exec npx tsx --tsconfig "$cfg" src/run.ts "$@"
