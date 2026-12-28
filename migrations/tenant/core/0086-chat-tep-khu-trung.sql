-- 0086: chat nội bộ — không lưu trùng tệp (khử trùng theo nội dung, chỉ phía máy chủ).
-- * `attachments.content_sha256`: SHA-256 (hex) của object trong kho, máy chủ tự đọc và tính SAU khi tải lên xong (không nhận hash từ máy khách).
--   Trong cùng tenant đã có object cùng hash + cùng dung lượng thì bản ghi mới trỏ về `storage_key` cũ và object vừa tải bị xoá. NULL = chưa tính
--   (tệp cũ, lỗi đọc kho, tenant chưa chạy migration này).
-- * Bỏ ràng buộc UNIQUE của `storage_key`: nhiều bản ghi (mỗi hội thoại/tin một bản ghi, quyền xem vẫn theo bản ghi) được dùng chung một object.
--   Thay bằng chỉ mục thường để đếm tham chiếu khi xoá: chỉ xoá object khi không còn bản ghi nào trỏ tới.
-- * Chỉ mục `(content_sha256, size_bytes)` để tìm bản trùng.
-- Không viết lại bảng, không gán quyền; chạy lại nhiều lần vẫn an toàn. api cũ vẫn chạy được (luôn tạo khoá mới), nhưng SAU khi api mới đã khử trùng
-- thì KHÔNG quay lại api cũ: api cũ xoá object khi thu hồi tin mà không đếm tham chiếu.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

ALTER TABLE chat_schema.attachments ADD COLUMN IF NOT EXISTS content_sha256 varchar(64);
COMMENT ON COLUMN chat_schema.attachments.content_sha256 IS 'SHA-256 (hex) của object, máy chủ tính sau khi tải lên; dùng để khử trùng trong tenant. NULL = chưa tính';

DO $$
DECLARE
  constraint_name text;
BEGIN
  FOR constraint_name IN
    SELECT c.conname
      FROM pg_constraint c
      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
     WHERE c.conrelid = 'chat_schema.attachments'::regclass
       AND c.contype = 'u'
       AND array_length(c.conkey, 1) = 1
       AND a.attname = 'storage_key'
  LOOP
    EXECUTE format('ALTER TABLE chat_schema.attachments DROP CONSTRAINT %I', constraint_name);
  END LOOP;
END
$$;

CREATE INDEX IF NOT EXISTS idx_chat_attachments_storage_key ON chat_schema.attachments(storage_key);
CREATE INDEX IF NOT EXISTS idx_chat_attachments_content
  ON chat_schema.attachments(content_sha256, size_bytes) WHERE content_sha256 IS NOT NULL;
