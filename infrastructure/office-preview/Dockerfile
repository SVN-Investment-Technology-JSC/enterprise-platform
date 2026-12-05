# Máy chủ chuyển tệp Office đời cũ (.doc .xls .ppt .pptx .odt .ods .odp .rtf) sang PDF để xem trước trong ERP (docs/office-preview.md).
# Image mỏng bọc Gotenberg (LibreOffice không giao diện) đã ghim phiên bản, biến thể `-libreoffice` không kèm Chromium nên nhẹ hơn.
# CHỈ chạy trong mạng nội bộ của compose: không publish cổng, không qua gateway; chỉ api và workspace-api gọi `http://office-preview:3000`.
FROM gotenberg/gotenberg:8.40.0-libreoffice

# Chạy bằng người dùng `gotenberg` (uid 1001) của image gốc, không cần quyền root.
USER gotenberg

# Giới hạn (đổi ở đây, không qua biến môi trường, để image lúc nào cũng an toàn):
# - api-timeout: một lần chuyển quá 60 giây thì bị cắt (tệp treo/rất nặng không chiếm LibreOffice mãi); phía ERP chờ 65 giây.
# - libreoffice-restart-after: LibreOffice bị khởi động lại sau mỗi 25 lần chuyển để không phình bộ nhớ.
# - libreoffice-idle-shutdown-timeout: không ai dùng 2 phút thì tắt LibreOffice, trả RAM cho máy (lần chuyển sau tự mở lại).
# - libreoffice-max-queue-size: hàng đợi tối đa 10 yêu cầu; quá thì trả 503 thay vì dồn ứ.
# - libreoffice-deny-private-ips / deny-public-ips: tệp Office có thể nhúng liên kết/ảnh ở xa; chặn mọi kết nối ra ngoài (SSRF/rò rỉ).
# - api-disable-download-from, webhook-disable: tắt các đường để Gotenberg tự tải URL hoặc gọi ngược ra ngoài.
# - api-body-limit: tệp nguồn tối đa 20 MB (ERP đã chặn trước; đây là chốt thứ hai).
# - Macro: LibreOffice giữ mức bảo mật mặc định (chỉ chạy macro ký tin cậy) và không có mạng ra ngoài nên macro/JS không làm được gì.
CMD ["gotenberg", \
  "--gotenberg-hide-banner", \
  "--log-std-format=json", \
  "--api-timeout=60s", \
  "--api-body-limit=22MB", \
  "--api-disable-download-from", \
  "--api-disable-root-route-telemetry", \
  "--webhook-disable", \
  "--prometheus-disable-collect", \
  "--libreoffice-auto-start=false", \
  "--libreoffice-start-timeout=30s", \
  "--libreoffice-restart-after=25", \
  "--libreoffice-idle-shutdown-timeout=120s", \
  "--libreoffice-max-queue-size=10", \
  "--libreoffice-deny-private-ips", \
  "--libreoffice-deny-public-ips"]

EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD curl -fsS http://127.0.0.1:3000/health >/dev/null || exit 1
