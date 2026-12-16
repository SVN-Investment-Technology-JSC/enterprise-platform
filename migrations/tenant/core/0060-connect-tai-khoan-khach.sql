-- SVN Connect (kênh chat với khách hàng, đối tác): tài khoản khách, định danh, lời mời, phiên, thiết bị, yêu cầu OTP.
-- * Khách KHÔNG nằm trong core_schema.users và không liên kết crm_schema: họ là danh bạ riêng của kênh này, nằm trong DB của đúng một tenant
--   (cột tenant_id giữ để phòng thủ nhiều lớp và để audit; ranh giới thật là DB tenant). Không có bảng nào ở đây tham chiếu bảng của core hay chat nội bộ.
-- * customer_identities: số điện thoại (E.164) và email, duy nhất trong tenant. Số điện thoại chỉ "đã xác minh" khi mã OTP đến qua Zalo;
--   email chỉ "đã xác minh" khi mã đến qua email (kênh dự phòng).
-- * customer_invitations: mã mời lưu BĂM (không lưu mã gốc), có hạn, số lần dùng, thu hồi; kind 'group' dẫn thẳng vào một nhóm.
-- * customer_sessions: refresh token lưu BĂM; customer_devices: đăng ký nhận đẩy (web push / FCM) riêng cho khách.
-- * otp_requests: mã OTP lưu dạng HMAC (không lưu mã gốc), có hạn, số lần thử, khoá tạm.
-- Chỉ thêm bảng mới, chạy lại nhiều lần vẫn an toàn; không gán quyền cho ai (quyền connect.* cấu hình ở web).
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE SCHEMA IF NOT EXISTS connect_schema;

CREATE TABLE IF NOT EXISTS connect_schema.customer_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  display_name varchar(80) NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'blocked', 'deleted')),
  created_via_invitation_id uuid,
  last_seen_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS connect_schema.customer_identities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES connect_schema.customer_accounts(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL,
  provider varchar(16) NOT NULL CHECK (provider IN ('phone', 'email')),
  subject varchar(254) NOT NULL,
  verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, subject)
);
CREATE INDEX IF NOT EXISTS customer_identities_account_idx ON connect_schema.customer_identities(account_id);

CREATE TABLE IF NOT EXISTS connect_schema.customer_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  kind varchar(16) NOT NULL DEFAULT 'tenant' CHECK (kind IN ('tenant', 'group')),
  code_hash char(64) NOT NULL UNIQUE,
  code_hint varchar(8) NOT NULL DEFAULT '',
  label varchar(120) NOT NULL DEFAULT '',
  assigned_user_id uuid,
  group_conversation_id uuid,
  expires_at timestamptz NOT NULL,
  max_uses integer CHECK (max_uses IS NULL OR max_uses > 0),
  used_count integer NOT NULL DEFAULT 0,
  revoked_at timestamptz,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS customer_invitations_created_idx ON connect_schema.customer_invitations(created_at DESC);

CREATE TABLE IF NOT EXISTS connect_schema.invitation_redemptions (
  invitation_id uuid NOT NULL REFERENCES connect_schema.customer_invitations(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES connect_schema.customer_accounts(id) ON DELETE CASCADE,
  redeemed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (invitation_id, account_id)
);

CREATE TABLE IF NOT EXISTS connect_schema.customer_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES connect_schema.customer_accounts(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL,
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
CREATE INDEX IF NOT EXISTS customer_sessions_account_idx ON connect_schema.customer_sessions(account_id) WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS connect_schema.customer_devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES connect_schema.customer_accounts(id) ON DELETE CASCADE,
  session_id uuid REFERENCES connect_schema.customer_sessions(id) ON DELETE SET NULL,
  kind varchar(16) NOT NULL CHECK (kind IN ('webpush', 'fcm')),
  platform varchar(16) NOT NULL DEFAULT 'web',
  token text NOT NULL,
  keys jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  disabled_at timestamptz,
  UNIQUE (kind, token)
);
CREATE INDEX IF NOT EXISTS customer_devices_account_idx ON connect_schema.customer_devices(account_id) WHERE disabled_at IS NULL;

CREATE TABLE IF NOT EXISTS connect_schema.otp_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  phone varchar(20) NOT NULL,
  email varchar(254),
  channel varchar(16) NOT NULL CHECK (channel IN ('zalo', 'email', 'fake', 'none')),
  invitation_id uuid,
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
CREATE INDEX IF NOT EXISTS otp_requests_created_idx ON connect_schema.otp_requests(created_at DESC);
CREATE INDEX IF NOT EXISTS otp_requests_phone_idx ON connect_schema.otp_requests(phone, created_at DESC);
