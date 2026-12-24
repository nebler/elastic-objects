#!/bin/bash
# Usage: reviews/platform-probes/worker/run.sh   (port 8830, state in a temp dir, stops its own server)
cd "$(dirname "$0")"; ST=$(mktemp -d); W=../../../runtime/node_modules/.bin/wrangler; PORT=8830; U=http://127.0.0.1:$PORT
export CI=1 WRANGLER_SEND_METRICS=false
start() { $W dev --port $PORT --inspector-port 8831 --ip 127.0.0.1 --persist-to $ST --show-interactive-dev-session=false >$ST/log 2>&1 & PID=$!; for i in $(seq 60); do curl -s -o /dev/null $U/x && return; sleep .5; done; cat $ST/log; exit 1; }
kids() { for c in $(pgrep -P $1); do echo $c; kids $c; done; }
stop() { K=$(kids $PID); kill $PID $K 2>/dev/null; wait $PID 2>/dev/null; sleep 1; }
trap stop EXIT
workerd() { for p in $(kids $PID); do ps -o pid=,comm= -p $p; done | awk '/workerd/{print $1}'; }
cpu() { # cumulative CPU seconds
  for p in $(workerd); do ps -o cputime= -p $p; done | awk -F: '{s+=$1*60+$2}END{print s+0}'; }
g() { echo "$1: $(curl -s --max-time 280 "$U$1")"; }
echo "load: $(uptime)"; start
g "/create?n=50&p=c"; g "/create?n=50&p=d"
g "/steady?n=500"; g "/steady?n=500"; g /dir; g /defaults
g "/boot?p=c"; sleep 25; g "/boot?p=c"
F() { find $ST -name '*.sqlite' | wc -l; }; F0=$(F); g "/bogus?n=50"; echo "sqlite files before and after looking up 50 objects that do not exist: $F0 $(F)"
stop; start; g "/first?n=50&p=c"; g "/first?n=50&p=c"
stop; rm -rf $ST/v3; start
idle() { A=$(cpu); sleep 20; B=$(cpu); echo "$1: workerd CPU $(echo "($B-$A)/20*100" | bc -l | cut -c1-5)% of a core over 20 s; RSS MB: $(for p in $(workerd); do ps -o rss= -p $p; done | awk '{s+=$1}END{print s/1024}')"; }
sleep 12; idle "nothing"
g "/make?kind=plain&n=1000&p=i"; sleep 15; idle "1000 idle plain DOs"
g "/make?kind=elastic&n=1000&p=i"; sleep 15; idle "1000 idle elastic objects"
g /ticks
