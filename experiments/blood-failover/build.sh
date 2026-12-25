#!/usr/bin/env bash
# Build the explorer in release mode.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
. ./env.sh
mkdir -p .blood/bin
"$BLOOD" build elastic.failover_report.main --release -o .blood/bin/report
