-- 0024: chat nội bộ của core — tên gợi nhớ (kiểu Zalo). Mỗi người tự đặt cho đồng nghiệp một tên riêng, chỉ người đặt thấy;
-- tên thật trong hệ thống không đổi. Chỉ hiển thị ở chat 1-1 và danh sách người của chính người đặt.
-- Chỉ thêm bảng mới, chạy lại nhiều lần vẫn an toàn. Bản app cũ không đọc bảng này; bản app mới chịu được bảng chưa có
-- (lỗi 42P01): danh sách tên gợi nhớ rỗng, đặt tên trả 503 kèm thông báo.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS chat_schema.contact_aliases (
  owner_id uuid NOT NULL,
  target_user_id uuid NOT NULL,
  alias text NOT NULL CHECK (char_length(alias) BETWEEN 1 AND 60),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, target_user_id)
);
