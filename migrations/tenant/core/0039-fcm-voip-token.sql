-- 0039: token VoIP của iOS (PushKit) để đổ chuông cuộc gọi đến khi app đã tắt hẳn (docs/internal-calls.md, "Cuộc gọi đến khi app mobile tắt").
-- Gắn cùng dòng thiết bị với token FCM (cùng device_id): `voip_token` là chuỗi hex của PushKit, riêng với `token` FCM; `apns_sandbox` đánh dấu máy chạy
-- bản Debug Xcode (đẩy sang api.sandbox.push.apple.com). Đăng xuất / xoá thiết bị xoá cả dòng nên token VoIP đi theo.
-- Chỉ thêm cột có mặc định rỗng; chạy lại nhiều lần vẫn an toàn. Bản app cũ không gửi hai cột này.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE core_schema.fcm_device_tokens
  ADD COLUMN IF NOT EXISTS voip_token text,
  ADD COLUMN IF NOT EXISTS apns_sandbox boolean NOT NULL DEFAULT false;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fcm_device_tokens_voip_token_check'
  ) THEN
    ALTER TABLE core_schema.fcm_device_tokens
      ADD CONSTRAINT fcm_device_tokens_voip_token_check
      CHECK (voip_token IS NULL OR char_length(voip_token) BETWEEN 20 AND 512);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_fcm_device_tokens_voip
  ON core_schema.fcm_device_tokens(voip_token)
  WHERE voip_token IS NOT NULL;
