-- 0023: chat nội bộ của core — ghim tin nhắn ở đầu cuộc trò chuyện (kiểu Zalo). Tin ghim là của CẢ cuộc: mọi thành viên đều thấy,
-- thành viên nào cũng ghim/bỏ ghim được. Số tin ghim tối đa (CHAT_MAX_PINS) do ứng dụng giới hạn.
-- * Tin bị thu hồi (is_deleted) không hiện và không chiếm chỗ, dòng ghim tự gỡ khi tin bị xoá cứng (CASCADE).
-- Chỉ thêm bảng mới, chạy lại nhiều lần vẫn an toàn. Bản app cũ không đọc bảng này; bản app mới chịu được bảng chưa có
-- (lỗi 42P01): danh sách tin ghim rỗng, ghim trả 503 kèm thông báo.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS chat_schema.pinned_messages (
  message_id uuid PRIMARY KEY REFERENCES chat_schema.messages(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES chat_schema.conversations(id) ON DELETE CASCADE,
  pinned_by uuid NOT NULL,
  pinned_at timestamptz NOT NULL DEFAULT now()
);

-- Tin ghim của một cuộc, mới ghim trước.
CREATE INDEX IF NOT EXISTS idx_chat_pinned_messages_conversation
  ON chat_schema.pinned_messages (conversation_id, pinned_at DESC);
