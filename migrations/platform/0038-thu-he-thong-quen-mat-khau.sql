-- 0038: thư hệ thống do Super admin cấu hình + quên mật khẩu bằng email cá nhân của nhân viên doanh nghiệp.
-- * subscription_schema.platform_system_mail: một dòng cấu hình SMTP dùng chung cho mọi thư hệ thống (mã xác nhận, mật khẩu mới, thư thử).
--   Có dòng thì dùng dòng này, không có thì dùng biến SMTP_* như cũ. Mật khẩu SMTP chỉ lưu dạng mã hoá (AES-256-GCM, khoá con HKDF từ
--   MAIL_SECRET_KEY trên máy chủ, nhãn riêng 'platform/system-mail-smtp-password'), không bao giờ trả ra API hay nhật ký.
-- * identity_schema.tenant_password_forgot_requests: yêu cầu quên mật khẩu (trang đăng nhập chưa biết tenant nên tra mã yêu cầu ở DB nền tảng).
--   Chỉ lưu BĂM của mã 6 số; hết hạn 10 phút, tối đa 5 lần nhập sai, dùng một lần. Email nhận lấy lại từ DB tenant lúc xác nhận.
-- Chỉ thêm bảng mới; chạy lại nhiều lần vẫn an toàn; api cũ không đọc các bảng mới.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS subscription_schema.platform_system_mail (
  id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  host varchar(255) NOT NULL,
  port integer NOT NULL CHECK (port > 0 AND port < 65536),
  -- true: TLS ngay từ đầu (thường cổng 465); false: STARTTLS bắt buộc (thường cổng 587).
  secure boolean NOT NULL,
  username varchar(255),
  password_enc text,
  from_address varchar(254) NOT NULL,
  from_name varchar(120),
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE subscription_schema.platform_system_mail IS 'Cấu hình SMTP của thư hệ thống (Super admin); mật khẩu mã hoá bằng khoá con của MAIL_SECRET_KEY';

CREATE TABLE IF NOT EXISTS identity_schema.tenant_password_forgot_requests (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenancy_schema.tenants(id) ON DELETE CASCADE,
  core_user_id uuid NOT NULL,
  -- sha256 của email cá nhân đã xác nhận lúc gửi mã: đổi email giữa chừng thì mã cũ không còn dùng được.
  email_hash char(64) NOT NULL,
  code_hash char(64) NOT NULL,
  attempts smallint NOT NULL DEFAULT 0,
  max_attempts smallint NOT NULL DEFAULT 5,
  expires_at timestamptz NOT NULL,
  resend_after timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS tenant_password_forgot_requests_user_idx
  ON identity_schema.tenant_password_forgot_requests (tenant_id, core_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS tenant_password_forgot_requests_expiry_idx
  ON identity_schema.tenant_password_forgot_requests (expires_at);
