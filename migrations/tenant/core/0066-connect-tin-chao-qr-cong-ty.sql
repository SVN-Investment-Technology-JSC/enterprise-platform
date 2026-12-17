-- 0066: SVN Connect làm lại giao diện (docs/svn-connect.md mục 4.3.13).
--  * Tin chào tự động: bật/tắt + nội dung, gửi MỘT lần khi khách vào lần đầu.
--  * QR CÔNG TY cố định (link chung in danh thiếp/website): lưu mã của link chung đang dùng để quản trị xem lại và tải QR bất cứ lúc nào.
--    Mã này CÔNG KHAI theo thiết kế (in lên giấy, ai quét cũng vào mục "Chờ nhận") nên lưu thẳng; lời mời vẫn tra bằng băm như mọi lời mời khác.
-- Trạng thái Chờ nhận / Đang xử lý / Đã xong dùng LẠI cột có sẵn (conversations.status + assigned_user_id), không thêm cột.
-- Chỉ thêm cột có giá trị mặc định; chạy lại nhiều lần vẫn an toàn.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE connect_schema.settings
  ADD COLUMN IF NOT EXISTS welcome_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS welcome_message text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS company_link_code varchar(64),
  ADD COLUMN IF NOT EXISTS company_link_invitation_id uuid;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'connect_settings_welcome_len_check') THEN
    ALTER TABLE connect_schema.settings ADD CONSTRAINT connect_settings_welcome_len_check CHECK (char_length(welcome_message) <= 1000);
  END IF;
END $$;

-- Tin chào chỉ gửi một lần cho mỗi khách (kể cả khi khách mở lại link trên chính thiết bị đó).
ALTER TABLE connect_schema.customer_accounts
  ADD COLUMN IF NOT EXISTS welcomed_at timestamptz;
