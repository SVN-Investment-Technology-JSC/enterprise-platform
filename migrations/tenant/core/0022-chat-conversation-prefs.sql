-- 0022: chat nội bộ của core — tuỳ chọn cuộc trò chuyện của từng người (kiểu Zalo), chỉ lưu theo thành viên.
-- * `pinned_at`: ghim cuộc lên đầu danh sách (ghim sau xếp trước).
-- * `muted_until`: tắt thông báo có thời hạn; null cùng `muted = true` là tắt vô thời hạn. Hết hạn thì tự bật lại
--   (so với giờ hiện tại lúc truy vấn, không cần tác vụ nền).
-- * `marked_unread`: "Đánh dấu chưa đọc", xoá khi người này mở/đọc hoặc gửi tin vào cuộc.
-- * `hidden_at`: "Ẩn trò chuyện"/"Xoá hội thoại"; cuộc ẩn khỏi danh sách tới khi có tin mới hơn mốc này hoặc người
--   này mở/gửi lại.
-- Chỉ thêm cột, chạy lại nhiều lần vẫn an toàn.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE chat_schema.members
  ADD COLUMN IF NOT EXISTS pinned_at timestamptz,
  ADD COLUMN IF NOT EXISTS muted_until timestamptz,
  ADD COLUMN IF NOT EXISTS marked_unread boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS hidden_at timestamptz;
