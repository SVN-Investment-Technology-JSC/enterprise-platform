-- "Ẩn trạng thái hoạt động" (cài đặt chat theo người, cạnh "Ẩn trạng thái đã xem" của 0049): bật thì đồng nghiệp và khách KHÔNG thấy người này đang trực tuyến
-- hay "hoạt động lúc …" (realtime-api bỏ họ khỏi ảnh chụp và tín hiệu trực tuyến; chat với khách bỏ họ khỏi trạng thái nhân viên). Không đối ứng: vẫn thấy người khác.
-- Chỉ thêm cột có mặc định; chạy lại được; bản cũ không đọc cột này (mọi người vẫn hiện như trước).
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS chat_schema.user_settings (
  user_id uuid PRIMARY KEY,
  hide_read_receipts boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE chat_schema.user_settings ADD COLUMN IF NOT EXISTS hide_presence boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS user_settings_hide_presence_idx ON chat_schema.user_settings (user_id) WHERE hide_presence;
