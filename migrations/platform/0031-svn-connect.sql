-- SVN Connect (kênh chat với khách hàng) ở tầng NỀN TẢNG: một Zalo OA CHUNG cho toàn hệ thống gửi OTP (ZNS) tới số điện thoại khách,
-- cấu hình các kênh OTP, ghi đè theo tenant, nhật ký OTP.
-- * zalo_oa_config: đúng một dòng (id = true). App secret, refresh token, access token đều lưu MÃ HOÁ AES-256-GCM (khoá nằm ở biến môi
--   trường CONNECT_SECRET_KEY, không nằm trong DB); API không bao giờ trả các giá trị này ra ngoài, chỉ trả trạng thái.
-- * otp_settings: đúng một dòng. Công tắc từng kênh (Zalo, email dự phòng), hạn mã, số lần thử, giãn cách gửi lại, thời gian khoá tạm.
--   Mặc định bật email dự phòng để dùng được trước khi có OA; Zalo mặc định tắt cho tới khi cấu hình xong.
-- * tenant_connect_overrides: ghi đè theo tenant các thông số OTP (null = theo mặc định hệ thống). Hạn mức OTP ngày/tháng, số khách tối đa,
--   bật tính năng Connect nằm ở danh mục hạn mức chung (subscription_schema), không ở đây.
-- * otp_log: mỗi lần gửi OTP một dòng, KHÔNG lưu số điện thoại hay mã (chỉ băm và 3 số cuối) để đối soát chi phí theo tenant.
-- Chỉ thêm bảng mới, chạy lại nhiều lần vẫn an toàn.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE SCHEMA IF NOT EXISTS connect_platform_schema;

CREATE TABLE IF NOT EXISTS connect_platform_schema.zalo_oa_config (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  app_id varchar(64) NOT NULL DEFAULT '',
  oa_id varchar(64) NOT NULL DEFAULT '',
  otp_template_id varchar(64) NOT NULL DEFAULT '',
  otp_param_name varchar(40) NOT NULL DEFAULT 'otp',
  app_secret_cipher text,
  refresh_token_cipher text,
  access_token_cipher text,
  access_token_expires_at timestamptz,
  refresh_token_obtained_at timestamptz,
  last_refreshed_at timestamptz,
  last_error varchar(300),
  last_error_at timestamptz,
  consecutive_failures integer NOT NULL DEFAULT 0,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS connect_platform_schema.otp_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  zalo_enabled boolean NOT NULL DEFAULT false,
  email_enabled boolean NOT NULL DEFAULT true,
  otp_ttl_seconds integer NOT NULL DEFAULT 300 CHECK (otp_ttl_seconds BETWEEN 60 AND 1800),
  otp_max_attempts integer NOT NULL DEFAULT 5 CHECK (otp_max_attempts BETWEEN 1 AND 20),
  otp_resend_seconds integer NOT NULL DEFAULT 60 CHECK (otp_resend_seconds BETWEEN 10 AND 900),
  lock_seconds integer NOT NULL DEFAULT 900 CHECK (lock_seconds BETWEEN 60 AND 86400),
  per_phone_hour integer NOT NULL DEFAULT 5 CHECK (per_phone_hour BETWEEN 1 AND 100),
  per_ip_hour integer NOT NULL DEFAULT 20 CHECK (per_ip_hour BETWEEN 1 AND 1000),
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO connect_platform_schema.otp_settings (id) VALUES (true) ON CONFLICT DO NOTHING;
INSERT INTO connect_platform_schema.zalo_oa_config (id) VALUES (true) ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS connect_platform_schema.tenant_connect_overrides (
  tenant_id uuid PRIMARY KEY REFERENCES tenancy_schema.tenants(id) ON DELETE CASCADE,
  otp_ttl_seconds integer CHECK (otp_ttl_seconds IS NULL OR otp_ttl_seconds BETWEEN 60 AND 1800),
  otp_max_attempts integer CHECK (otp_max_attempts IS NULL OR otp_max_attempts BETWEEN 1 AND 20),
  otp_resend_seconds integer CHECK (otp_resend_seconds IS NULL OR otp_resend_seconds BETWEEN 10 AND 900),
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS connect_platform_schema.otp_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  channel varchar(16) NOT NULL,
  outcome varchar(16) NOT NULL CHECK (outcome IN ('sent', 'failed', 'throttled', 'suppressed', 'test')),
  phone_hash char(64),
  phone_tail varchar(4),
  ip_hash char(64),
  error_code varchar(40),
  provider_message_id varchar(100),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS otp_log_tenant_idx ON connect_platform_schema.otp_log(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS otp_log_created_idx ON connect_platform_schema.otp_log(created_at DESC);
