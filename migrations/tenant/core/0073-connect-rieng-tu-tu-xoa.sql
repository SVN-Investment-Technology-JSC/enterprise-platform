-- 0073: SVN Connect theo mẫu khách hàng (đợt 23/12 tối) — "Tin nhắn & quyền riêng tư" của khách (mẫu màn 11, phần W1).
-- * `messages.expires_at`: tin KHÁCH gửi khi bật "Tự xoá tin nhắn sau…" (24 giờ / 7 ngày / 30 ngày). Hết hạn thì ẩn khỏi mọi khung chat của khách,
--   nhân viên chỉ thấy "Tin đã tự xoá"; dòng tin VẪN GIỮ trong CSDL cho chứng từ và nhật ký kiểm toán của công ty (không xoá cứng, không job dọn).
-- * `settings.customer_auto_delete_allowed`, `settings.customer_export_allowed`: công ty có cho khách dùng "Tự xoá tin nhắn" và "Xuất cuộc trò chuyện (PDF)"
--   không (Cài đặt Khách hàng; mặc định cho phép). Tắt tự xoá: tin mới của khách không còn hạn, tin đã hẹn giờ trước đó vẫn theo hạn cũ.
-- Quyền riêng tư của khách (đã xem, đang nhập, lưu lịch sử, tự xoá) đọc từ `customer_accounts.privacy` (jsonb, migration 0072 của phần tài khoản);
-- thiếu cột thì máy chủ dùng mặc định. Chỉ thêm cột có thể rỗng/có mặc định; chạy lại nhiều lần vẫn an toàn; api cũ không đọc các cột mới.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE connect_schema.messages ADD COLUMN IF NOT EXISTS expires_at timestamptz;
COMMENT ON COLUMN connect_schema.messages.expires_at IS 'Tin tự xoá (khách bật "Tự xoá tin nhắn sau…"): quá mốc này thì ẩn với khách, nhân viên thấy "Tin đã tự xoá"; dòng vẫn giữ cho kiểm toán. null = không tự xoá';

ALTER TABLE connect_schema.settings ADD COLUMN IF NOT EXISTS customer_auto_delete_allowed boolean NOT NULL DEFAULT true;
ALTER TABLE connect_schema.settings ADD COLUMN IF NOT EXISTS customer_export_allowed boolean NOT NULL DEFAULT true;
COMMENT ON COLUMN connect_schema.settings.customer_auto_delete_allowed IS 'Cho khách dùng "Tự xoá tin nhắn sau…" (tin khách gửi có hạn hiển thị)';
COMMENT ON COLUMN connect_schema.settings.customer_export_allowed IS 'Cho khách "Xuất cuộc trò chuyện (PDF)"';
