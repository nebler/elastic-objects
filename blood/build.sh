#!/bin/sh
# Rebuild ticket_sale.wasm with the project-local Blood toolchain (v0.0.21).
# Needs a wasm32-capable clang and wasm-ld (Homebrew llvm + lld on macOS).
# HOME and XDG_CACHE_HOME point into ./.blood so nothing is written to ~.
set -eu
cd "$(dirname "$0")"
BLOOD=../blood-src-download/toolchain/toolchains/v0.0.21/blood
export HOME="$PWD/.blood/home" XDG_CACHE_HOME="$PWD/.blood/cache"
export BLOOD_CC="${BLOOD_CC:-/opt/homebrew/opt/llvm/bin/clang}" BLOOD_WASM_LD="${BLOOD_WASM_LD:-$(command -v wasm-ld)}"
mkdir -p "$HOME" "$XDG_CACHE_HOME"
"$BLOOD" check .
"$BLOOD" build demo.tickets.root --release --target wasm32-unknown-unknown --emit cdylib -o ticket_sale.wasm
node -e 'const m=new WebAssembly.Module(require("fs").readFileSync("ticket_sale.wasm"));const e=new WebAssembly.Instance(m,{}).exports;e.__wasm_call_ctors?.();if(e.ts_selftest()!==1)process.exit(1);console.log("ticket_sale.wasm ok, imports:",WebAssembly.Module.imports(m).length)'
