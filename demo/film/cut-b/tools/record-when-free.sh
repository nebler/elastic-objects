#!/bin/sh
# Waits until the demo's ports are free, starts the real local demo, records one run, stops it.
# It only ever stops the server that it started.
cd "$(dirname "$0")/../../.." || exit 1
LOG=$(mktemp)
for i in $(seq 1 "${TRIES:-200}"); do
  if lsof -iTCP:8787 -iTCP:8788 -sTCP:LISTEN >/dev/null 2>&1; then sleep 10; continue; fi
  node showcase.mjs >"$LOG" 2>&1 &
  P=$!
  j=0; while kill -0 $P 2>/dev/null && ! grep -q "localhost:8788" "$LOG" && [ $j -lt 90 ]; do sleep 1; j=$((j+1)); done
  if kill -0 $P 2>/dev/null && ! grep -q "in use" "$LOG" && grep -q "localhost:8788" "$LOG"; then
    sleep 2; MY_SERVER=1 node film/cut-b/tools/record-trace.mjs; R=$?
    kill -INT $P; wait $P 2>/dev/null; [ $R -eq 0 ] && exit 0
  fi
  cat "$LOG"; kill -INT $P 2>/dev/null; sleep 10
done
exit 1
