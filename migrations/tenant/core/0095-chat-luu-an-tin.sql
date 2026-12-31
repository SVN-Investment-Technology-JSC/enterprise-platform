-- 0095: chat nội bộ — THAO TÁC TIN NHẮN theo từng người (như Zalo; cùng nghĩa với ERP Connect ở 0074).
-- * `saved_messages`: "Lưu tin nhắn" của TỪNG người, xem lại ở "Tin nhắn đã lưu"; chỉ người lưu thấy. Hạn mức mỗi người do ứng dụng kiểm.
-- * `message_hides`: "Xoá chỉ ở phía tôi": tin chỉ ẩn với chính người đó (mọi thiết bị của họ); người khác vẫn thấy đủ.
-- "Đánh dấu chưa đọc từ tin này" dùng lại `members.last_read_at` + `members.marked_unread` (không thêm cột).
-- Tin bị xoá cứng (cả cuộc bị xoá) thì dòng lưu/ẩn tự đi theo (CASCADE).
-- Chỉ thêm bảng mới; chạy lại nhiều lần vẫn an toàn. Api cũ không đọc các bảng này; api mới tự kiểm bảng đã có chưa (chưa có: đọc như chưa lưu/ẩn gì,
-- ghi trả 503). Không gán quyền.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS chat_schema.saved_messages (
  user_id uuid NOT NULL,
  message_id uuid NOT NULL REFERENCES chat_schema.messages(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES chat_schema.conversations(id) ON DELETE CASCADE,
  saved_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, message_id)
);
COMMENT ON TABLE chat_schema.saved_messages IS 'Tin nhắn đã lưu của từng người (chat nội bộ); chỉ người lưu thấy';
-- Màn "Tin nhắn đã lưu": mới lưu trước, phân trang theo (saved_at, message_id).
CREATE INDEX IF NOT EXISTS idx_chat_saved_messages_owner
  ON chat_schema.saved_messages (user_id, saved_at DESC, message_id DESC);
-- Xoá cứng tin / cuộc trò chuyện (khoá ngoại CASCADE) tìm dòng theo tin, theo cuộc.
CREATE INDEX IF NOT EXISTS idx_chat_saved_messages_message
  ON chat_schema.saved_messages (message_id);
CREATE INDEX IF NOT EXISTS idx_chat_saved_messages_conversation
  ON chat_schema.saved_messages (conversation_id);

CREATE TABLE IF NOT EXISTS chat_schema.message_hides (
  user_id uuid NOT NULL,
  message_id uuid NOT NULL REFERENCES chat_schema.messages(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES chat_schema.conversations(id) ON DELETE CASCADE,
  hidden_at timestamptz NOT NULL DEFAULT now(),
  -- Khoá chính theo tin trước: trang tin, tin cuối, số chưa đọc kiểm "tin này đã bị người xem ẩn chưa" bằng đúng khoá này.
  PRIMARY KEY (message_id, user_id)
);
COMMENT ON TABLE chat_schema.message_hides IS 'Xoá chỉ ở phía tôi (chat nội bộ): tin chỉ ẩn với người này';
CREATE INDEX IF NOT EXISTS idx_chat_message_hides_conversation
  ON chat_schema.message_hides (conversation_id, user_id);
