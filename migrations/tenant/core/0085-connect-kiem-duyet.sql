-- 0085: ERP Connect — kiểm duyệt (NĐ 147/2024: gỡ nội dung, khoá tài khoản vi phạm).
-- * `messages.moderated_at`: tin của khách bị quản trị gỡ (quyền `connect.moderate`): như thu hồi (ẩn nội dung, tệp với mọi người) nhưng hiện
--   "Tin nhắn đã bị gỡ". Bản gốc (nội dung, tệp, thời điểm gửi) + lý do + người gỡ lưu ở `audit_logs` (action `message.moderate`); khoá / mở khoá
--   tài khoản khách là `customer.block` / `customer.unblock` kèm lý do. Đó là nhật ký kiểm duyệt, không tự xoá.
-- * Chỉ mục `audit_logs(action, created_at)`: xem nhật ký kiểm duyệt và dọn dòng truy cập cũ (đăng nhập/đăng xuất) theo thời hạn giữ của nền tảng.
-- Chỉ thêm cột có thể rỗng và chỉ mục; chạy lại nhiều lần vẫn an toàn; api cũ không đọc cột mới.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

ALTER TABLE connect_schema.messages ADD COLUMN IF NOT EXISTS moderated_at timestamptz;
COMMENT ON COLUMN connect_schema.messages.moderated_at IS 'Tin bị quản trị gỡ (kiểm duyệt): ẩn với mọi người, hiện "Tin nhắn đã bị gỡ"; bản gốc ở audit_logs (message.moderate)';

CREATE INDEX IF NOT EXISTS audit_logs_action_idx ON connect_schema.audit_logs(action, created_at DESC);
