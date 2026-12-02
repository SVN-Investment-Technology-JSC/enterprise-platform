-- 0048: tối ưu LƯU TRỮ chat công việc/dự án (đo trên 2 triệu tin giả, xem docs/chat-storage-research-2026-12-02.md).
--  1. Chỉ mục `parent_id` chỉ cho tin trả lời (khoảng 95% tin có parent_id NULL): giảm khoảng 80% chỉ mục này. Mọi truy vấn `parent_id = X`
--     vẫn dùng được chỉ mục một phần (X khác NULL).
--  2. Chỉ mục trigram cho tìm tin (ILIKE '%từ%'); tạo extension `pg_trgm` TRONG khối bắt lỗi, không đủ quyền thì bỏ qua (tìm tin vẫn
--     chạy, chậm hơn).
--  3. `fillfactor = 90` cho `chat_messages` CHỈ KHI KHÔNG có chỉ mục trigram: chừa chỗ để sửa/xoá tin dùng HOT. Chỉ mục trigram trên `body`
--     khiến sửa/xoá nội dung không dùng được HOT dù có chừa chỗ (đo: 0%), nên có trigram thì giữ fillfactor mặc định.
-- Lưu ý khoá: dựng chỉ mục thường khoá GHI bảng trong lúc chạy (migrator bọc mỗi file trong một giao dịch nên không dùng được
-- CREATE INDEX CONCURRENTLY). Bảng chat công việc còn nhỏ nên vài giây; bảng lớn thì dựng bằng tay ngoài migrator trước.
-- Chỉ thêm chỉ mục/thuộc tính và gỡ MỘT chỉ mục bị thay thế; chạy lại nhiều lần vẫn an toàn. Bản app cũ không bị ảnh hưởng.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

CREATE INDEX IF NOT EXISTS idx_chat_messages_parent_partial
    ON workspace_schema.chat_messages (parent_id) WHERE parent_id IS NOT NULL;
DROP INDEX IF EXISTS workspace_schema.idx_chat_messages_parent;

DO $$
DECLARE
  ext_schema text;
BEGIN
  BEGIN
    CREATE EXTENSION IF NOT EXISTS pg_trgm;
  EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'Bỏ qua chỉ mục trigram cho chat công việc: không tạo được extension pg_trgm (%).', SQLERRM;
  END;
  SELECT n.nspname INTO ext_schema
    FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
   WHERE e.extname = 'pg_trgm';
  IF ext_schema IS NOT NULL THEN
    EXECUTE format(
      'CREATE INDEX IF NOT EXISTS idx_chat_messages_body_trgm ON workspace_schema.chat_messages USING gin (body %I.gin_trgm_ops)',
      ext_schema);
  ELSE
    ALTER TABLE workspace_schema.chat_messages SET (fillfactor = 90);
  END IF;
END
$$;
