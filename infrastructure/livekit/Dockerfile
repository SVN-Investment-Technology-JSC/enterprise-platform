# Máy chủ cuộc gọi (SFU LiveKit) của ERP. Image mỏng bọc `livekit/livekit-server` đã ghim phiên bản: cấu hình KHÔNG nằm sẵn trong image mà
# được sinh từ biến môi trường lúc khởi động (infrastructure/livekit/entrypoint.sh), nên không có bí mật nào trong image hay trong Git.
# Bản gốc là image "scratch" (không có shell) nên chép tệp chạy sang Alpine để có `envsubst`.
FROM livekit/livekit-server:v1.13.11 AS livekit

FROM alpine:3.22
RUN apk add --no-cache gettext-envsubst ca-certificates tini \
 && addgroup -S livekit && adduser -S -G livekit livekit
COPY --from=livekit /livekit-server /usr/local/bin/livekit-server
COPY infrastructure/livekit/livekit.yaml.tmpl /etc/livekit/livekit.yaml.tmpl
COPY infrastructure/livekit/entrypoint.sh /usr/local/bin/livekit-entrypoint
RUN chmod 0755 /usr/local/bin/livekit-entrypoint
USER livekit
# 7880: tín hiệu (HTTP/WebSocket, qua gateway), 7881: WebRTC qua TCP, 7882/udp: WebRTC qua UDP (một cổng cho mọi kết nối), 3478: TURN.
EXPOSE 7880 7881 7882/udp 3478/udp
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:7880/ || [ -f /tmp/livekit.idle ] || exit 1
ENTRYPOINT ["/sbin/tini", "--", "/usr/local/bin/livekit-entrypoint"]
