-- Hộp thông báo của trợ lý máy tính: lưu thông báo (chuông, chat nội bộ, chat công việc) của người đã liên kết trợ lý để máy
-- tắt hoặc mất mạng nối lại là bù được. Giữ tối đa 14 ngày và 500 mục mỗi người (dọn khi ghi). Bảng mới, không có dữ liệu cũ.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS core_schema.desktop_notices (
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  id uuid NOT NULL,
  user_id uuid NOT NULL,
  category varchar(16) NOT NULL CHECK (category IN ('notification', 'chat', 'work_chat')),
  title varchar(300) NOT NULL,
  body varchar(600) NOT NULL DEFAULT '',
  link varchar(500) NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT desktop_notices_link_relative CHECK (link LIKE '/%' AND link NOT LIKE '//%')
);

-- Một sự kiện chỉ ghi một lần cho mỗi người dù bị giao lại.
CREATE UNIQUE INDEX IF NOT EXISTS desktop_notices_user_id_idx ON core_schema.desktop_notices (user_id, id);
CREATE INDEX IF NOT EXISTS desktop_notices_user_seq_idx ON core_schema.desktop_notices (user_id, seq DESC);
CREATE INDEX IF NOT EXISTS desktop_notices_age_idx ON core_schema.desktop_notices (occurred_at);
