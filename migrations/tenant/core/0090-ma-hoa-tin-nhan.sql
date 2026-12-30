-- 0090: mã hoá tin nhắn khi lưu (encryption at rest) cho chat nội bộ (chat_schema) và ERP Connect (connect_schema). Xem docs/ma-hoa-tin-nhan.md.
-- * `core_schema.message_encryption_keys`: khoá dữ liệu (DEK) của tenant theo phiên bản, ĐÃ BỌC bằng khoá chủ (KEK) ở biến môi trường
--   `CHAT_ENCRYPTION_KEYS`. Ứng dụng tự tạo phiên bản 1 khi bật `CHAT_ENCRYPTION=on`; job xoay khoá thêm phiên bản mới. Đúng một dòng đang dùng.
-- * `core_schema.message_encryption_jobs`: tiến độ job chuyển dữ liệu cũ / xoay khoá / giải mã ngược (con trỏ theo id), để dừng giữa chừng rồi
--   chạy tiếp được.
-- * `search_tokens bigint[]` ở hai bảng tin và `connect_schema.conversations.preview_tokens`: chỉ mục tìm kiếm mù (HMAC các tiền tố từ của bản
--   rõ). Bản rõ cũ để NULL, tìm bằng cột bản rõ như cũ.
-- * Bản mã dài hơn bản rõ: bỏ các ràng buộc độ dài trên cột được mã hoá (giới hạn trên bản rõ nay kiểm ở tầng ứng dụng, giữ đúng số cũ) và nới
--   varchar → text (đổi kiểu không ghi lại bảng). Ràng buộc trần mới rộng (chống ghi rác) thêm NOT VALID nên không quét bảng cũ.
-- Không xoá chỉ mục trigram cũ trên `chat_schema.messages.body` ở đây (tin bản rõ còn dùng khi chưa chuyển xong); tài liệu hướng dẫn xoá tay sau.
-- Chạy lại nhiều lần vẫn an toàn. Không gán quyền.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '120s';

CREATE TABLE IF NOT EXISTS core_schema.message_encryption_keys (
  version integer PRIMARY KEY CHECK (version > 0),
  -- `kw1:<base64(iv|bản mã DEK|tag)>`, bọc bằng khoá chủ `kek_version`.
  wrapped_key text NOT NULL,
  kek_version varchar(32) NOT NULL,
  -- Nhãn lần xoay khoá (`CHAT_ENCRYPTION_ROTATE_ID`): mỗi nhãn tạo đúng một phiên bản.
  label varchar(64),
  is_active boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  rewrapped_at timestamptz,
  retired_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_message_encryption_keys_active
  ON core_schema.message_encryption_keys ((true)) WHERE is_active;
CREATE UNIQUE INDEX IF NOT EXISTS uq_message_encryption_keys_label
  ON core_schema.message_encryption_keys (label) WHERE label IS NOT NULL;
COMMENT ON TABLE core_schema.message_encryption_keys IS 'Khoá dữ liệu mã hoá tin nhắn (đã bọc bằng khoá chủ ở biến môi trường). Mất khoá chủ là mất toàn bộ tin đã mã hoá.';

CREATE TABLE IF NOT EXISTS core_schema.message_encryption_jobs (
  -- Bảng đích, vd `chat_schema.messages`.
  target varchar(64) NOT NULL,
  -- `encrypt` (mã hoá bản rõ + mã hoá lại về phiên bản đang dùng) hoặc `decrypt` (giải mã ngược khi rollback).
  mode varchar(16) NOT NULL CHECK (mode IN ('encrypt', 'decrypt')),
  -- Phiên bản DEK đích (0 với `decrypt`).
  key_version integer NOT NULL DEFAULT 0,
  last_id uuid,
  rows_changed bigint NOT NULL DEFAULT 0,
  passes integer NOT NULL DEFAULT 0,
  started_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  done_at timestamptz,
  PRIMARY KEY (target, mode, key_version)
);

-- Chỉ mục tìm kiếm mù.
ALTER TABLE chat_schema.messages ADD COLUMN IF NOT EXISTS search_tokens bigint[];
CREATE INDEX IF NOT EXISTS idx_chat_messages_search_tokens
  ON chat_schema.messages USING gin (search_tokens) WHERE search_tokens IS NOT NULL;
ALTER TABLE connect_schema.messages ADD COLUMN IF NOT EXISTS search_tokens bigint[];
CREATE INDEX IF NOT EXISTS idx_connect_messages_search_tokens
  ON connect_schema.messages USING gin (search_tokens) WHERE search_tokens IS NOT NULL;
-- Tìm theo tin cuối ở hộp thư nhân viên (trước là ILIKE trên `last_message_preview`). Không cần chỉ mục: truy vấn hộp thư đã quét theo phạm vi.
ALTER TABLE connect_schema.conversations ADD COLUMN IF NOT EXISTS preview_tokens bigint[];

-- Bỏ ràng buộc độ dài cũ trên cột sẽ chứa bản mã (tên tự sinh hoặc tên riêng; tìm theo nội dung), thêm trần rộng NOT VALID.
DO $$
DECLARE
  item record;
  constraint_name text;
BEGIN
  FOR item IN
    SELECT * FROM (VALUES
      ('chat_schema.messages', 'body', 'ck_chat_messages_body_stored'),
      ('chat_schema.group_notes', 'body', 'ck_chat_group_notes_body_stored'),
      ('connect_schema.messages', 'body', 'ck_connect_messages_body_stored'),
      ('connect_schema.group_notes', 'body', 'ck_connect_group_notes_body_stored'),
      ('connect_schema.internal_notes', 'body', 'ck_connect_internal_notes_body_stored')
    ) AS t(rel, col, new_name)
  LOOP
    CONTINUE WHEN to_regclass(item.rel) IS NULL;
    FOR constraint_name IN
      SELECT con.conname
        FROM pg_constraint con
       WHERE con.conrelid = item.rel::regclass
         AND con.contype = 'c'
         AND con.conname <> item.new_name
         AND pg_get_constraintdef(con.oid) LIKE '%char_length(' || item.col || ')%'
    LOOP
      EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', item.rel, constraint_name);
    END LOOP;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = item.rel::regclass AND conname = item.new_name) THEN
      EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I CHECK (char_length(%I) <= 40000) NOT VALID', item.rel, item.new_name, item.col);
    END IF;
  END LOOP;
END $$;

-- varchar(n) → text (không ghi lại bảng, không dựng lại chỉ mục). Bảng nào chưa có (tenant cũ bỏ qua migration đó) thì bỏ qua.
DO $$
DECLARE
  item record;
BEGIN
  FOR item IN
    SELECT * FROM (VALUES
      ('chat_schema.attachments', 'file_name'),
      ('chat_schema.group_notes', 'title'),
      ('chat_schema.polls', 'question'),
      ('chat_schema.poll_options', 'label'),
      ('chat_schema.reminders', 'title'),
      ('connect_schema.conversations', 'last_message_preview'),
      ('connect_schema.attachments', 'file_name'),
      ('connect_schema.group_notes', 'title'),
      ('connect_schema.polls', 'question'),
      ('connect_schema.poll_options', 'label'),
      ('connect_schema.reminders', 'title')
    ) AS t(rel, col)
  LOOP
    IF to_regclass(item.rel) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE %s ALTER COLUMN %I TYPE text', item.rel, item.col);
    END IF;
  END LOOP;
END $$;

COMMENT ON COLUMN chat_schema.messages.search_tokens IS 'Chỉ mục tìm kiếm mù: HMAC các tiền tố từ của bản rõ (NULL với tin bản rõ cũ)';
COMMENT ON COLUMN connect_schema.messages.search_tokens IS 'Chỉ mục tìm kiếm mù: HMAC các tiền tố từ của bản rõ (NULL với tin bản rõ cũ)';
