-- 0066: SVN Connect, gọi thoại/video giữa KHÁCH và NHÂN VIÊN (hợp đồng ERP-local/connect-goi-hop-dong.md; docs/svn-connect.md mục 4.3.7).
-- * Thẻ cuộc gọi trong hội thoại Connect: tin `kind = 'call'` do worker ghi khi cuộc gọi kết thúc, `call_meta` (ConnectCallCardMeta), MỘT thẻ cho mỗi
--   cuộc gọi (chỉ mục duy nhất theo callId: sự kiện giao lại không tạo thẻ thứ hai).
-- * Token VoIP (PushKit) của iPhone khách đi cùng dòng thiết bị FCM: đổ chuông khi app đã tắt hẳn; `apns_sandbox` cho bản Debug.
-- Chỉ thêm cột có thể rỗng / nới CHECK; chạy lại nhiều lần vẫn an toàn; app và API cũ không đọc các cột mới.
-- Chạy migration này TRƯỚC khi đưa api/worker mới lên (truy vấn tin đọc cột `call_meta`, đăng ký thiết bị ghi `voip_token`).
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE connect_schema.messages ADD COLUMN IF NOT EXISTS call_meta jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'messages_kind_check' AND conrelid = 'connect_schema.messages'::regclass
       AND pg_get_constraintdef(oid) LIKE '%call%'
  ) THEN
    ALTER TABLE connect_schema.messages DROP CONSTRAINT IF EXISTS messages_kind_check;
    ALTER TABLE connect_schema.messages ADD CONSTRAINT messages_kind_check CHECK (kind IN ('text', 'system', 'call'));
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS messages_call_id_idx
  ON connect_schema.messages ((call_meta ->> 'callId'))
  WHERE kind = 'call';

ALTER TABLE connect_schema.customer_devices
  ADD COLUMN IF NOT EXISTS voip_token text,
  ADD COLUMN IF NOT EXISTS apns_sandbox boolean NOT NULL DEFAULT false;
