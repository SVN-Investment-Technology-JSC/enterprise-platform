#!/bin/sh
# Sinh /tmp/livekit.yaml từ biến môi trường rồi chạy LiveKit. Không in bí mật ra log.
#
# Chưa đặt LIVEKIT_API_KEY / LIVEKIT_API_SECRET / LIVEKIT_NODE_IP (chưa bật tính năng gọi) thì container ở CHẾ ĐỘ NGHỈ (vẫn "khoẻ", không chiếm
# cổng, không ghi gì): deploy cả stack lên khi chưa cấu hình gọi không làm hỏng gì, realtime-api cũng không có LIVEKIT_* nên nút gọi tự ẩn.
set -eu

if [ -z "${LIVEKIT_API_KEY:-}" ] || [ -z "${LIVEKIT_API_SECRET:-}" ] || [ -z "${LIVEKIT_NODE_IP:-}" ]; then
  echo "LiveKit: chưa cấu hình (cần LIVEKIT_API_KEY, LIVEKIT_API_SECRET, LIVEKIT_NODE_IP) - ở chế độ nghỉ, tính năng gọi đang tắt."
  touch /tmp/livekit.idle
  exec sleep 2147483647
fi

# LiveKit đọc khoá API từ LIVEKIT_KEYS ("khoá: bí mật"); ghép từ hai biến để realtime-api và máy chủ dùng chung một cặp, đặt một lần.
export LIVEKIT_KEYS="${LIVEKIT_API_KEY}: ${LIVEKIT_API_SECRET}"
export LIVEKIT_LOG_LEVEL="${LIVEKIT_LOG_LEVEL:-info}"
export LIVEKIT_USE_EXTERNAL_IP="${LIVEKIT_USE_EXTERNAL_IP:-false}"
export LIVEKIT_TURN_ENABLED="${LIVEKIT_TURN_ENABLED:-true}"
export LIVEKIT_TURN_DOMAIN="${LIVEKIT_TURN_DOMAIN:-$LIVEKIT_NODE_IP}"
export LIVEKIT_TURN_RELAY_START="${LIVEKIT_TURN_RELAY_START:-50000}"
export LIVEKIT_TURN_RELAY_END="${LIVEKIT_TURN_RELAY_END:-50100}"
export CALL_ROOM_MAX_PARTICIPANTS="${CALL_ROOM_MAX_PARTICIPANTS:-50}"
export LIVEKIT_SUBSCRIPTION_LIMIT_VIDEO="${LIVEKIT_SUBSCRIPTION_LIMIT_VIDEO:-16}"
export LIVEKIT_SUBSCRIPTION_LIMIT_AUDIO="${LIVEKIT_SUBSCRIPTION_LIMIT_AUDIO:-0}"

envsubst < /etc/livekit/livekit.yaml.tmpl > /tmp/livekit.yaml
exec /usr/local/bin/livekit-server --config /tmp/livekit.yaml
