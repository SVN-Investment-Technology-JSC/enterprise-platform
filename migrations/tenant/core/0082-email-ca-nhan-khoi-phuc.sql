-- 0082: EMAIL CÁ NHÂN (email khôi phục) của nhân viên, khác email đăng nhập công ty. Người dùng tự nhập trong "Tài khoản của tôi", xác nhận
-- bằng mã 6 số gửi tới chính email đó; quên mật khẩu thì mật khẩu mới được gửi tới email đã xác nhận.
-- * core_schema.user_recovery_emails: một dòng mỗi người dùng. `email` + `verified_at` là email ĐÃ xác nhận; `pending_email` là email đang chờ
--   nhập mã (đổi email thì email cũ vẫn dùng cho tới khi email mới được xác nhận).
-- * core_schema.user_recovery_email_codes: mã xác nhận, chỉ lưu BĂM; hết hạn 10 phút, tối đa 5 lần nhập sai, dùng một lần.
-- Chỉ thêm bảng mới; chạy lại nhiều lần vẫn an toàn; api cũ không đọc các bảng mới. Không gán quyền cho ai.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS core_schema.user_recovery_emails (
  user_id uuid PRIMARY KEY REFERENCES core_schema.users(id) ON DELETE CASCADE,
  email varchar(254),
  verified_at timestamptz,
  pending_email varchar(254),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_user_recovery_emails_verified CHECK ((email IS NULL) = (verified_at IS NULL))
);

CREATE TABLE IF NOT EXISTS core_schema.user_recovery_email_codes (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES core_schema.users(id) ON DELETE CASCADE,
  email varchar(254) NOT NULL,
  code_hash char(64) NOT NULL,
  attempts smallint NOT NULL DEFAULT 0,
  max_attempts smallint NOT NULL DEFAULT 5,
  expires_at timestamptz NOT NULL,
  resend_after timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS user_recovery_email_codes_user_idx
  ON core_schema.user_recovery_email_codes (user_id, created_at DESC);
