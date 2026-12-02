-- 0026: chat nội bộ — chỉ mục cho khoá ngoại `messages.reply_to_id` (trả lời tin).
-- Không có chỉ mục này, mỗi lần xoá một tin (xoá cả cuộc trò chuyện kéo theo xoá hàng loạt tin) PostgreSQL phải quét toàn bảng tin
-- để kiểm các tin trả lời nó (ON DELETE SET NULL): xoá một cuộc có hàng nghìn tin sẽ quét bảng hàng nghìn lần.
-- Chỉ thêm chỉ mục một phần (chỉ tin có trả lời), chạy lại nhiều lần vẫn an toàn.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

CREATE INDEX IF NOT EXISTS idx_chat_messages_reply_to
  ON chat_schema.messages (reply_to_id) WHERE reply_to_id IS NOT NULL;
