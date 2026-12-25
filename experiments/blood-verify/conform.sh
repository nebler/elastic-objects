#!/usr/bin/env bash
# Conformance of runtime/ with the Blood model in oracle.wasm. Uses the vitest that runtime/ installs.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
exec ../../runtime/node_modules/.bin/vitest run --globals --disableConsoleIntercept --root . --testTimeout=600000 conform.test.ts
