-- 0029: tối ưu LƯU TRỮ chat nội bộ (đo trên 2 triệu tin giả, xem docs/chat-storage-research-2026-12-02.md).
--  1. `chat_schema.message_client_keys`: khoá chống gửi trùng TẠM (giữ 1–2 ngày, ứng dụng dọn theo lô) thay cho cột `client_id` + chỉ mục
--     duy nhất `uq_chat_messages_client` trên bảng tin (chỉ mục đó chiếm khoảng 21% dung lượng). Tin mới ghi `client_id = NULL`.
--     Cột `client_id` và chỉ mục cũ được GIỮ LẠI ở file này (bản app cũ vẫn dùng); chỉ mục cũ gỡ ở 0030.
--  2. `messages.has_link` (tin chữ còn hiệu lực có http(s)://) thay cho chỉ mục điều kiện theo `body`: chỉ mục cũ phụ thuộc cột `body` và
--     `is_deleted` nên mọi lần sửa/xoá tin đều không dùng được HOT và phải cập nhật cả 6 chỉ mục. Chỉ mục cũ gỡ ở 0030.
--  3. Chỉ mục trigram cho tìm tin (ILIKE '%từ%'): tạo extension `pg_trgm` TRONG khối bắt lỗi, không đủ quyền thì bỏ qua (tìm tin vẫn chạy,
--     chỉ chậm hơn); chỉ tạo chỉ mục khi extension có.
--  4. `fillfactor = 90` cho bảng tin CHỈ KHI KHÔNG có chỉ mục trigram: chừa chỗ để sửa/xoá tin dùng HOT (đo: 0% → 90%). Chỉ mục trigram trên
--     `body` khiến mọi lần sửa/xoá nội dung không dùng được HOT dù có chừa chỗ (đo: vẫn 0%), nên có trigram thì giữ fillfactor mặc định để
--     khỏi tốn thêm 10% dung lượng vô ích. Sửa/xoá tin chỉ vài phần trăm số tin nên cái giá này nhỏ so với tìm tin nhanh hơn hàng trăm lần.
-- Lưu ý khoá: dựng chỉ mục thường khoá GHI bảng `messages` trong lúc chạy (migrator bọc mỗi file trong một giao dịch nên không dùng được
-- CREATE INDEX CONCURRENTLY). Bảng chat còn nhỏ nên vài giây; bảng lớn (hàng triệu tin) thì dựng bằng tay ngoài migrator trước,
-- file này chỉ còn `IF NOT EXISTS`. Chỉ thêm cột/bảng/chỉ mục; chạy lại nhiều lần vẫn an toàn. Bản app cũ không đọc những thứ này.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

-- 1. Khoá chống gửi trùng tạm.
CREATE TABLE IF NOT EXISTS chat_schema.message_client_keys (
  conversation_id uuid NOT NULL,
  sender_id uuid NOT NULL,
  client_id varchar(64) NOT NULL,
  message_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (conversation_id, sender_id, client_id)
);
-- Dọn bản ghi quá hạn theo lô.
CREATE INDEX IF NOT EXISTS idx_chat_message_client_keys_created
  ON chat_schema.message_client_keys (created_at);

-- 2. Cột has_link: thêm cột hằng số là thay đổi metadata (không ghi lại bảng).
ALTER TABLE chat_schema.messages ADD COLUMN IF NOT EXISTS has_link boolean NOT NULL DEFAULT false;
UPDATE chat_schema.messages SET has_link = true
 WHERE NOT has_link AND kind = 'text' AND NOT is_deleted AND body ~* 'https?://';
CREATE INDEX IF NOT EXISTS idx_chat_messages_has_link
  ON chat_schema.messages (conversation_id, created_at DESC, id DESC) WHERE has_link;

-- 3-4. Tìm tin bằng trigram (không đủ quyền tạo extension thì bỏ qua, không làm hỏng migration); không có trigram thì chừa chỗ cho HOT.
DO $$
DECLARE
  ext_schema text;
BEGIN
  BEGIN
    CREATE EXTENSION IF NOT EXISTS pg_trgm;
  EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'Bỏ qua chỉ mục trigram cho chat: không tạo được extension pg_trgm (%).', SQLERRM;
  END;
  SELECT n.nspname INTO ext_schema
    FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
   WHERE e.extname = 'pg_trgm';
  IF ext_schema IS NOT NULL THEN
    EXECUTE format(
      'CREATE INDEX IF NOT EXISTS idx_chat_messages_body_trgm ON chat_schema.messages USING gin (body %I.gin_trgm_ops)',
      ext_schema);
  ELSE
    ALTER TABLE chat_schema.messages SET (fillfactor = 90);
  END IF;
END
$$;
