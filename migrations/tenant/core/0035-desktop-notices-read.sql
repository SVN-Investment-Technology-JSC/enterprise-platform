-- Trợ lý máy tính: thông báo CŨ cũng hiện trong trợ lý (không chỉ phát sinh sau khi liên kết máy), mang đúng trạng thái đã đọc.
--  · source_id: mã thông báo chuông gốc (notification_schema.notifications.id) của mục loại 'notification'; để đọc trạng thái đã đọc
--    hiện tại từ chuông của web và để bù thông báo cũ không bị trùng.
--  · read_at: đã đọc lúc bù (thông báo đã đọc trên web từ trước).
-- Cột mới cho phép rỗng; không đổi dữ liệu cũ.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE core_schema.desktop_notices ADD COLUMN IF NOT EXISTS source_id uuid;
ALTER TABLE core_schema.desktop_notices ADD COLUMN IF NOT EXISTS read_at timestamptz;
CREATE INDEX IF NOT EXISTS desktop_notices_source_idx ON core_schema.desktop_notices (user_id, source_id) WHERE source_id IS NOT NULL;
