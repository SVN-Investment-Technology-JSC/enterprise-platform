-- 0049: chỉ mục cho màn Tài liệu duyệt theo cấp, có phân trang (đo trên tenant savina: 6.344 thư mục, 12.530 tài liệu).
--  1. `document_folders (parent_id, name) WHERE is_active`: mở một thư mục thì lấy con trực tiếp theo tên, kể cả cấp gốc
--     (`parent_id IS NULL`). Chỉ mục cũ đều mở đầu bằng `project_id` nên mọi lần mở một nút đều quét cả bảng thư mục.
--  2. `documents (updated_at DESC, id) WHERE status = 'active'`: danh sách phẳng/tìm kiếm lấy trang đầu theo "mới cập nhật"
--     bằng LIMIT thay vì sắp xếp lại toàn bộ tài liệu.
--  3. `documents (folder_id, updated_at DESC) WHERE status = 'active'`: nội dung một thư mục theo thứ tự hiển thị.
--  4. Chỉ mục trigram cho `documents.name` (ILIKE '%từ%'); tạo extension `pg_trgm` TRONG khối bắt lỗi, không đủ quyền thì bỏ
--     qua (tìm tên vẫn chạy, chậm hơn).
-- Chỉ thêm chỉ mục; chạy lại nhiều lần vẫn an toàn. Bản app cũ không bị ảnh hưởng.
-- Lưu ý khoá: dựng chỉ mục thường khoá GHI bảng trong lúc chạy (migrator bọc mỗi file trong một giao dịch nên không dùng được
-- CREATE INDEX CONCURRENTLY); hai bảng này chỉ vài nghìn dòng nên chỉ mất vài chục mili giây.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

CREATE INDEX IF NOT EXISTS idx_doc_folders_parent_name
    ON workspace_schema.document_folders (parent_id, name) WHERE is_active;

CREATE INDEX IF NOT EXISTS idx_documents_active_updated
    ON workspace_schema.documents (updated_at DESC, id) WHERE status = 'active';

CREATE INDEX IF NOT EXISTS idx_documents_folder_active_updated
    ON workspace_schema.documents (folder_id, updated_at DESC) WHERE status = 'active';

DO $$
DECLARE
  ext_schema text;
BEGIN
  BEGIN
    CREATE EXTENSION IF NOT EXISTS pg_trgm;
  EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'Bỏ qua chỉ mục trigram cho tên tài liệu: không tạo được extension pg_trgm (%).', SQLERRM;
  END;
  SELECT n.nspname INTO ext_schema
    FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
   WHERE e.extname = 'pg_trgm';
  IF ext_schema IS NOT NULL THEN
    EXECUTE format(
      'CREATE INDEX IF NOT EXISTS idx_documents_name_trgm ON workspace_schema.documents USING gin (name %I.gin_trgm_ops)',
      ext_schema);
  END IF;
END
$$;
