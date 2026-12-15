-- Mail: chế độ báo thư mới theo từng hộp thư ('all' = mọi thư mới chưa đọc; 'important' = chỉ thư gắn cờ hoặc đánh dấu quan trọng cao).
-- Công tắc tổng "Thông báo thư mới" của người dùng KHÔNG nằm ở đây: dùng chung bảng tuỳ chọn thông báo (notification_schema.preferences, phân hệ 'mail').
-- Idempotent; chưa áp lên máy chủ nào. Tenant chưa có cột này vẫn chạy bình thường (mọi thư mới được báo như trước).
ALTER TABLE core_schema.mail_accounts
  ADD COLUMN IF NOT EXISTS notify_mode text NOT NULL DEFAULT 'all' CHECK (notify_mode IN ('all', 'important'));
