#!/usr/bin/env bash
# ./check.sh SCENARIO [BUG] [FENCE]   Explore one scenario. Stops itself above CAP_MB of memory.
# MAX is the most states, FOLD=0 keeps the vaults apart (easier traces, more states).
set -uo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
RUN="$1" BUG="${2:-None}" FENCE="${3:-Off}" MAX="${MAX:-3000000}" FOLD="${FOLD:-1}" .blood/bin/report &
pid=$!
peak=0
while kill -0 "$pid" 2>/dev/null; do
  mb=$(( $(ps -o rss= -p "$pid" 2>/dev/null || echo 0) / 1024 ))
  [ "$mb" -gt "$peak" ] && peak=$mb
  if [ "$mb" -gt "${CAP_MB:-3000}" ]; then kill "$pid"; echo "STOPPED  $1 ${2:-None} ${3:-Off}: above ${CAP_MB:-3000} MB"; break; fi
  sleep 0.2
done
wait "$pid" 2>/dev/null
echo "           peak memory $peak MB"
