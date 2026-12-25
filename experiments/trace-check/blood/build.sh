#!/usr/bin/env bash
# Builds the counter. The model comes from ../../blood-failover, unchanged.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
. ./env.sh
cp ../../blood-failover/src/{vault,failover_model}.blood src/
mkdir -p .blood/bin
"$BLOOD" build elastic.parity.main --release -o .blood/bin/parity
