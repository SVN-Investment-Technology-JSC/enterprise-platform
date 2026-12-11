-- Cài đặt chat theo từng người. Hiện có `hide_read_receipts`: bật thì người khác KHÔNG thấy mốc "đã xem" của người này (máy chủ thay mốc đọc
-- bằng mốc đã nhận khi trả cho người khác, nên bên gửi thấy "Đã nhận"); số chưa đọc của chính họ không đổi. Chỉ thêm bảng mới, chạy lại được;
-- bản app cũ không đọc bảng này (luôn thấy "Đã xem" như trước với người chưa bật).
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS chat_schema.user_settings (
  user_id uuid PRIMARY KEY,
  hide_read_receipts boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);
