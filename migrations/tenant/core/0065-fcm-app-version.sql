-- 0065: phiên bản app di động đang chạy trên từng thiết bị đăng ký FCM (docs/mobile-app-version.md), để máy chủ chỉ đẩy "Đã có SVN ERP x.y.z"
-- tới máy còn bản cũ. App gửi `appVersion` (vd 1.4.0) và `appBuild` (số build, Android = versionCode) mỗi lần đăng ký token; bản app cũ
-- không gửi thì hai cột để trống và được coi là bản cũ (vẫn nhận báo bản mới). Số 0065 vì 0060–0064 đã dùng ở nhánh Họp/SVN Connect.
-- Chỉ thêm cột có thể rỗng; chạy lại nhiều lần vẫn an toàn.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE core_schema.fcm_device_tokens
  ADD COLUMN IF NOT EXISTS app_version varchar(32),
  ADD COLUMN IF NOT EXISTS app_build integer;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fcm_device_tokens_app_build_check'
  ) THEN
    ALTER TABLE core_schema.fcm_device_tokens
      ADD CONSTRAINT fcm_device_tokens_app_build_check
      CHECK (app_build IS NULL OR app_build >= 0);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_fcm_device_tokens_platform
  ON core_schema.fcm_device_tokens(platform);
