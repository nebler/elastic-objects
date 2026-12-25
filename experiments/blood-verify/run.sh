#!/usr/bin/env bash
# Build the report in release mode and run it. Arguments go to the program.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
. ./env.sh
mkdir -p .blood/bin
"$BLOOD" build elastic.report.main --release -o .blood/bin/report
exec .blood/bin/report "$@"
