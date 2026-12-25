#!/usr/bin/env bash
# Compile the oracle to oracle.wasm. Needs a clang with wasm32 and wasm-ld.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
. ./env.sh
"$BLOOD" build elastic.oracle.root --release --target wasm32-unknown-unknown --emit cdylib -o oracle.wasm
