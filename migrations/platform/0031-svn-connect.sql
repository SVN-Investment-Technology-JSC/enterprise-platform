-- SVN Connect (kênh chat với khách hàng) ở tầng NỀN TẢNG: một Zalo OA CHUNG cho toàn hệ thống gửi OTP (ZNS) tới số điện thoại khách,
-- cấu hình kênh OTP Zalo (KHÔNG có email/SMS), ghi đè theo tenant, nhật ký OTP.
-- * zalo_oa_config: đúng một dòng (id = true). App secret, refresh token, access token đều lưu MÃ HOÁ AES-256-GCM (khoá nằm ở biến môi
--   trường CONNECT_SECRET_KEY, không nằm trong DB); API không bao giờ trả các giá trị này ra ngoài, chỉ trả trạng thái.
-- * otp_settings: đúng một dòng. Công tắc kênh Zalo, hạn mã, số lần thử, giãn cách gửi lại, thời gian khoá tạm.
--   Zalo mặc định tắt cho tới khi cấu hình xong; khi tắt, khách vẫn vào được bằng link/QR (vãng lai) và xác minh số được ẩn.
-- * tenant_connect_overrides: ghi đè theo tenant các thông số OTP (null = theo mặc định hệ thống). Hạn mức OTP ngày/tháng, số khách tối đa,
--   bật tính năng Connect nằm ở danh mục hạn mức chung (subscription_schema), không ở đây.
-- * otp_log: mỗi lần gửi OTP một dòng, KHÔNG lưu số điện thoại hay mã (chỉ băm và 3 số cuối) để đối soát chi phí theo tenant.
-- * connect_identities / connect_identity_tenants / connect_identity_sessions: DANH TÍNH khách dùng chung toàn hệ thống (một số điện thoại, đăng nhập một lần bằng OTP)
--   và chỉ mục định tuyến "danh tính này có tài khoản khách ở những tenant nào". Đây là chỗ DUY NHẤT biết điều đó: không chứa hội thoại hay hồ sơ của tenant, và
--   không có API nào của nhân viên tenant đọc các bảng này. Mỗi tenant vẫn có tài khoản khách RIÊNG ở connect_schema.customer_accounts (DB tenant).
-- * connect_otp_requests: mã OTP (lưu HMAC) ở mức danh tính; tenant_id chỉ có khi mã gắn với một doanh nghiệp (lời mời, mã doanh nghiệp) để tính hạn mức.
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

-- Mẫu ZNS cho tin KHÔNG phải OTP: "Bạn có tin nhắn mới" (tham số: tên doanh nghiệp) và lời mời vào chat (tham số: tên khách, link). Trống = chưa bật tin đó.
ALTER TABLE connect_platform_schema.zalo_oa_config
  ADD COLUMN IF NOT EXISTS notify_template_id varchar(64) NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS notify_param_name varchar(40) NOT NULL DEFAULT 'name',
  ADD COLUMN IF NOT EXISTS invite_template_id varchar(64) NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS invite_name_param varchar(40) NOT NULL DEFAULT 'name',
  ADD COLUMN IF NOT EXISTS invite_link_param varchar(40) NOT NULL DEFAULT 'link';

CREATE TABLE IF NOT EXISTS connect_platform_schema.otp_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  zalo_enabled boolean NOT NULL DEFAULT false,
  otp_ttl_seconds integer NOT NULL DEFAULT 300 CHECK (otp_ttl_seconds BETWEEN 60 AND 1800),
  otp_max_attempts integer NOT NULL DEFAULT 5 CHECK (otp_max_attempts BETWEEN 1 AND 20),
  otp_resend_seconds integer NOT NULL DEFAULT 60 CHECK (otp_resend_seconds BETWEEN 10 AND 900),
  lock_seconds integer NOT NULL DEFAULT 900 CHECK (lock_seconds BETWEEN 60 AND 86400),
  guest_session_days integer NOT NULL DEFAULT 90 CHECK (guest_session_days BETWEEN 1 AND 365),
  guest_file_max_mb integer NOT NULL DEFAULT 5 CHECK (guest_file_max_mb BETWEEN 1 AND 100),
  guest_start_per_ip_hour integer NOT NULL DEFAULT 10 CHECK (guest_start_per_ip_hour BETWEEN 1 AND 1000),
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
  -- Khách vãng lai (vào bằng link, không OTP): cho phép hay không, và tệp/nội dung nhạy cảm chỉ gửi cho khách đã xác minh.
  guest_enabled boolean NOT NULL DEFAULT true,
  verified_only_files boolean NOT NULL DEFAULT false,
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

CREATE TABLE IF NOT EXISTS connect_platform_schema.connect_identities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Danh tính xác định bằng SỐ ĐIỆN THOẠI ĐÃ XÁC MINH (OTP Zalo). Khách vãng lai (vào bằng link/QR) không có danh tính này.
  phone_e164 varchar(20) NOT NULL UNIQUE,
  phone_hash char(64) NOT NULL UNIQUE,
  phone_verified_at timestamptz,
  display_name varchar(80) NOT NULL DEFAULT '',
  status varchar(8) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'left')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS connect_platform_schema.connect_identity_tenants (
  identity_id uuid NOT NULL REFERENCES connect_platform_schema.connect_identities(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES tenancy_schema.tenants(id) ON DELETE CASCADE,
  customer_account_id uuid NOT NULL,
  status varchar(8) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'left')),
  joined_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (identity_id, tenant_id),
  UNIQUE (tenant_id, customer_account_id)
);

CREATE TABLE IF NOT EXISTS connect_platform_schema.connect_identity_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  identity_id uuid NOT NULL REFERENCES connect_platform_schema.connect_identities(id) ON DELETE CASCADE,
  refresh_hash char(64) NOT NULL UNIQUE,
  previous_refresh_hash char(64),
  user_agent varchar(300) NOT NULL DEFAULT '',
  ip_hash char(64),
  platform varchar(16) NOT NULL DEFAULT 'web',
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);
CREATE INDEX IF NOT EXISTS connect_identity_sessions_identity_idx ON connect_platform_schema.connect_identity_sessions(identity_id) WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS connect_platform_schema.connect_otp_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  purpose varchar(16) NOT NULL DEFAULT 'login' CHECK (purpose IN ('login', 'change_phone', 'change_phone_old', 'delete', 'upgrade')),
  tenant_id uuid,
  identity_id uuid,
  account_id uuid,
  phone varchar(20) NOT NULL,
  channel varchar(16) NOT NULL CHECK (channel IN ('zalo', 'fake', 'none')),
  invitation_hash char(64),
  code_hash char(64) NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'verified', 'locked', 'expired', 'suppressed')),
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL,
  expires_at timestamptz NOT NULL,
  resend_after timestamptz NOT NULL,
  ip_hash char(64),
  provider_message_id varchar(100),
  verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS connect_otp_requests_created_idx ON connect_platform_schema.connect_otp_requests(created_at DESC);

CREATE TABLE IF NOT EXISTS connect_platform_schema.identity_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  identity_id uuid,
  action varchar(60) NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS identity_audit_identity_idx ON connect_platform_schema.identity_audit(identity_id, created_at DESC);

-- Ghép thiết bị bằng QR/mã ngắn (như Zalo Web): thiết bị MỚI xin mã, thiết bị ĐANG đăng nhập (thẻ theo tenant) duyệt; mã dùng một lần, hạn ngắn.
-- Chỉ là chỉ mục tạm: tenant_id/account_id điền lúc duyệt; phiên mới tạo ở DB của tenant.
CREATE TABLE IF NOT EXISTS connect_platform_schema.device_pairings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code_hash char(64) NOT NULL UNIQUE,
  poll_hash char(64) NOT NULL,
  device_name varchar(120) NOT NULL DEFAULT '',
  user_agent varchar(300) NOT NULL DEFAULT '',
  ip_hash char(64),
  -- Địa chỉ đã che (vd. 203.0.113.x) để người duyệt nhận ra máy lạ.
  ip_hint varchar(40) NOT NULL DEFAULT '',
  status varchar(10) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'denied', 'claimed')),
  tenant_id uuid,
  account_id uuid,
  approved_by_session uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  decided_at timestamptz
);
CREATE INDEX IF NOT EXISTS device_pairings_created_idx ON connect_platform_schema.device_pairings(created_at DESC);

-- Tra cứu phiên theo refresh token cũ (phát hiện dùng lại token đã xoay vòng) không quét cả bảng.
CREATE INDEX IF NOT EXISTS connect_identity_sessions_prev_idx ON connect_platform_schema.connect_identity_sessions(previous_refresh_hash) WHERE previous_refresh_hash IS NOT NULL;
