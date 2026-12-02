#!/usr/bin/env bash
# Khởi động / dừng api, worker, realtime-api (bản build trong apps/*/dist) cho bài đo tải chat.
# Dùng:  tools/load-test/chat/stack.sh start | stop | status
# Cần: docker compose của thư mục này đã chạy, đã chạy setup-db.mjs, đã `nx run-many -t build -p api worker realtime-api migrator`.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../../.." && pwd)"
# shellcheck disable=SC1091
source "$HERE/env.sh"
OUT="${LOAD_OUT:-/tmp/chat-load}"
mkdir -p "$OUT"

port_busy() { ss -ltn "( sport = :$1 )" | grep -q LISTEN; }

start_one() { # tên, cổng, tệp main, biến môi trường bổ sung...
  local name="$1" port="$2" main="$3"; shift 3
  if port_busy "$port"; then echo "Cổng $port đang bận, không khởi động $name"; return 1; fi
  env PORT="$port" "$@" node --max-old-space-size="${LOAD_NODE_HEAP_MB:-1536}" "$ROOT/$main" >"$OUT/$name.log" 2>&1 &
  echo $! >"$OUT/$name.pid"
  echo "$name: pid $(cat "$OUT/$name.pid"), cổng $port, log $OUT/$name.log"
}

case "${1:-status}" in
  start)
    start_one api "$LOAD_API_PORT" apps/api/dist/main.js
    start_one realtime "$LOAD_REALTIME_PORT" apps/realtime-api/dist/main.js
    start_one worker "${LOAD_WORKER_PORT:-3397}" apps/worker/dist/main.js
    ;;
  stop)
    for name in api realtime worker; do
      if [ -f "$OUT/$name.pid" ]; then kill "$(cat "$OUT/$name.pid")" 2>/dev/null || true; fi
    done
    echo "Đã gửi tín hiệu dừng tới các tiến trình do script này khởi động."
    ;;
  status)
    for name in api realtime worker; do
      if [ -f "$OUT/$name.pid" ] && kill -0 "$(cat "$OUT/$name.pid")" 2>/dev/null; then echo "$name: chạy (pid $(cat "$OUT/$name.pid"))"; else echo "$name: không chạy"; fi
    done
    ;;
esac
