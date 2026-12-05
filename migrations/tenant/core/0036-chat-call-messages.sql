-- Thẻ cuộc gọi trong hội thoại: tin nhắn loại 'call' do worker tạo khi cuộc gọi kết thúc (một tin cho mỗi cuộc, người gửi là người gọi).
-- Thêm cột call_meta (dữ liệu có cấu trúc của cuộc gọi) và cho phép kind = 'call'; mỗi cuộc gọi chỉ có một tin (chỉ mục duy nhất theo callId).
-- Tương thích ngược: bản app cũ chỉ ghi kind 'text'/'system' nên không đụng tới; tin cũ không đổi. Ràng buộc mới thêm NOT VALID (chỉ kiểm dòng
-- mới, không quét lại cả bảng tin trong giao dịch migration; dữ liệu cũ vốn đã thoả).
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE chat_schema.messages ADD COLUMN IF NOT EXISTS call_meta jsonb;

-- Gỡ ràng buộc loại tin cũ (tên tự sinh), rồi thêm ràng buộc mới có 'call'.
DO $$
DECLARE
  c record;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
     WHERE conrelid = 'chat_schema.messages'::regclass AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%kind%' AND pg_get_constraintdef(oid) LIKE '%''text''%' AND pg_get_constraintdef(oid) LIKE '%''system''%'
       AND pg_get_constraintdef(oid) NOT LIKE '%system_event%'
  LOOP
    EXECUTE format('ALTER TABLE chat_schema.messages DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;

ALTER TABLE chat_schema.messages DROP CONSTRAINT IF EXISTS ck_chat_messages_kind;
ALTER TABLE chat_schema.messages
  ADD CONSTRAINT ck_chat_messages_kind CHECK (kind IN ('text', 'system', 'call')) NOT VALID;
ALTER TABLE chat_schema.messages DROP CONSTRAINT IF EXISTS ck_chat_messages_call;
ALTER TABLE chat_schema.messages
  ADD CONSTRAINT ck_chat_messages_call CHECK ((kind = 'call') = (call_meta IS NOT NULL)) NOT VALID;

-- Idempotent theo callId: giao lại sự kiện hay hai lần phát cùng cuộc chỉ ra một tin.
CREATE UNIQUE INDEX IF NOT EXISTS uq_chat_messages_call
  ON chat_schema.messages ((call_meta ->> 'callId')) WHERE kind = 'call';
