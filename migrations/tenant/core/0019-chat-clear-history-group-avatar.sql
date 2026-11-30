-- 0019: chat nội bộ của core — xoá lịch sử phía mình, mục chia sẻ trong hội thoại và ảnh đại diện nhóm.
-- * `members.cleared_at`: người dùng bấm "Xoá lịch sử trò chuyện" thì chỉ đặt mốc; với người đó mọi danh sách (tin,
--   tin cuối, chưa đọc, mục chia sẻ) chỉ tính tin tạo sau mốc. Không xoá dữ liệu thật, người khác vẫn thấy đủ.
-- * `conversations.avatar_attachment_id`/`avatar_version`: ảnh đại diện nhóm lấy từ một ảnh đã gửi trong chính nhóm;
--   `avatar_version` tăng mỗi lần đặt/gỡ để URL `?v=` đổi theo (trình duyệt cache lâu dài). Tin chứa ảnh bị thu hồi
--   thì tệp bị xoá, khoá ngoại tự gỡ ảnh (ON DELETE SET NULL).
-- Chỉ thêm cột/ràng buộc/chỉ mục, chạy lại nhiều lần vẫn an toàn.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE chat_schema.members
  ADD COLUMN IF NOT EXISTS cleared_at timestamptz;

ALTER TABLE chat_schema.conversations
  ADD COLUMN IF NOT EXISTS avatar_attachment_id uuid REFERENCES chat_schema.attachments(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS avatar_version integer;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'ck_chat_conversations_avatar'
       AND conrelid = 'chat_schema.conversations'::regclass
  ) THEN
    -- Chỉ nhóm mới có ảnh đại diện riêng; phiên bản (nếu có) là số dương.
    ALTER TABLE chat_schema.conversations
      ADD CONSTRAINT ck_chat_conversations_avatar
      CHECK ((avatar_attachment_id IS NULL OR kind = 'group') AND (avatar_version IS NULL OR avatar_version > 0));
  END IF;
END
$$;

-- Xoá tệp đính kèm (thu hồi tin, dọn tệp tải lên bỏ dở) phải dò khoá ngoại ngược về cuộc trò chuyện.
CREATE INDEX IF NOT EXISTS idx_chat_conversations_avatar
  ON chat_schema.conversations(avatar_attachment_id) WHERE avatar_attachment_id IS NOT NULL;

-- Mục "Ảnh/video" và "Tệp": mọi tệp đã gắn tin của một cuộc (chưa có chỉ mục theo cuộc trò chuyện).
CREATE INDEX IF NOT EXISTS idx_chat_attachments_conversation
  ON chat_schema.attachments(conversation_id, message_id) WHERE message_id IS NOT NULL;

-- Mục "Liên kết": chỉ các tin chữ còn hiệu lực có chứa http(s)://, theo thứ tự mới đến cũ. Biểu thức điều kiện phải
-- viết giống hệt trong truy vấn (`chat.store.ts`, `LINK_MESSAGE_FILTER`) thì planner mới dùng được chỉ mục này.
CREATE INDEX IF NOT EXISTS idx_chat_messages_links
  ON chat_schema.messages(conversation_id, created_at DESC, id DESC)
  WHERE kind = 'text' AND NOT is_deleted AND body ~* 'https?://';
