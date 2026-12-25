# Source this. Points every Blood command at the project-local toolchain and
# keeps all caches in ./.blood (git-ignored). Nothing is written to ~.
here="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)"
export BLOOD_VERSION_USED=0.0.22
export BLOOD="${BLOOD:-$here/../../../blood-src-download/toolchain/toolchains/v$BLOOD_VERSION_USED/blood}"
export HOME="$here/.blood/home" XDG_CACHE_HOME="$here/.blood/cache" BLOOD_PKG_CACHE="$here/.blood/pkgs"
export BLOOD_CC="${BLOOD_CC:-/opt/homebrew/opt/llvm/bin/clang}" BLOOD_WASM_LD="${BLOOD_WASM_LD:-$(command -v wasm-ld)}"
export BLOOD_JOBS="${BLOOD_JOBS:-2}"
mkdir -p "$HOME" "$XDG_CACHE_HOME" "$BLOOD_PKG_CACHE"
