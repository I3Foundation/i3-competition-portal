#!/usr/bin/env bash
# Stops whatever is listening on a port, so `pnpm dev` can always start.
#   bash scripts/free-port.sh 3100
set -euo pipefail

PORT="${1:?usage: free-port.sh PORT}"
pids=$(lsof -nP -ti "tcp:$PORT" -sTCP:LISTEN 2>/dev/null || true)
[ -z "$pids" ] && exit 0

for pid in $pids; do
  echo "port $PORT in use by: $(ps -o command= -p "$pid" | cut -c1-80) (pid $pid) -- stopping it"
done
kill $pids 2>/dev/null || true

# Give it a few seconds to shut down cleanly, then force it.
for _ in 1 2 3 4 5; do
  lsof -nP -ti "tcp:$PORT" -sTCP:LISTEN >/dev/null 2>&1 || exit 0
  sleep 1
done
kill -9 $pids 2>/dev/null || true
