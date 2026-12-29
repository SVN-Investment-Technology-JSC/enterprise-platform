-- 0055: mã hoá khi lưu cho chat công việc/dự án của Workspace (cùng lớp mã hoá với chat nội bộ, migration core 0090). Xem docs/ma-hoa-tin-nhan.md.
-- * `chat_messages.search_tokens bigint[]`: chỉ mục tìm kiếm mù (HMAC các tiền tố từ của bản rõ). Tin bản rõ cũ để NULL, tìm bằng `body` như cũ.
-- * Bản mã dài hơn bản rõ: bỏ CHECK `char_length(body) <= 5000` (ứng dụng vẫn kiểm 5000 ký tự trên bản rõ), thêm trần rộng NOT VALID (không
--   quét bảng cũ); `chat_reminders.title` varchar(200) → text (đổi kiểu không ghi lại bảng; ứng dụng vẫn kiểm 200 ký tự).
-- * Dựng chỉ mục GIN có điều kiện quét bảng tin một lần (chỉ các dòng đã có HMAC, lúc đầu là 0 dòng nên nhanh).
-- Không xoá chỉ mục trigram cũ trên `body` ở đây (tin bản rõ còn dùng khi chưa chuyển xong); tài liệu hướng dẫn xoá tay sau.
-- Chạy lại nhiều lần vẫn an toàn. Không gán quyền.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '120s';

ALTER TABLE workspace_schema.chat_messages ADD COLUMN IF NOT EXISTS search_tokens bigint[];
CREATE INDEX IF NOT EXISTS idx_ws_chat_messages_search_tokens
  ON workspace_schema.chat_messages USING gin (search_tokens) WHERE search_tokens IS NOT NULL;
COMMENT ON COLUMN workspace_schema.chat_messages.search_tokens IS 'Chỉ mục tìm kiếm mù: HMAC các tiền tố từ của bản rõ (NULL với tin bản rõ cũ)';

ALTER TABLE workspace_schema.chat_messages DROP CONSTRAINT IF EXISTS chk_chat_messages_body_length;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'workspace_schema.chat_messages'::regclass AND conname = 'ck_ws_chat_messages_body_stored'
  ) THEN
    ALTER TABLE workspace_schema.chat_messages
      ADD CONSTRAINT ck_ws_chat_messages_body_stored CHECK (char_length(body) <= 40000) NOT VALID;
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('workspace_schema.chat_reminders') IS NOT NULL THEN
    ALTER TABLE workspace_schema.chat_reminders ALTER COLUMN title TYPE text;
  END IF;
END $$;
