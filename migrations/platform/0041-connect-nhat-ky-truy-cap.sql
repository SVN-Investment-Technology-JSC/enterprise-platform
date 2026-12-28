-- 0041: ERP Connect — nhật ký truy cập của khách (Luật An ninh mạng 2018, NĐ 53/2022, NĐ 147/2024: lưu thông tin tài khoản, thời gian đăng nhập/đăng xuất,
-- địa chỉ IP tối thiểu 2 năm).
-- * connect_platform_schema.access_log: mỗi lần đăng nhập / đăng xuất / hết phiên / thu hồi phiên một dòng, cho cả phiên TÀI KHOẢN chung (`scope = 'account'`,
--   bảng connect_identity_sessions) và phiên vào từng DOANH NGHIỆP (`scope = 'company'`, bảng connect_schema.customer_sessions ở DB tenant; `tenant_id`,
--   `account_id` là tài khoản khách ở doanh nghiệp đó). Ghi ngay lúc đăng nhập/đăng xuất; nhịp dọn định kỳ của api (ConnectMaintenance, 6 giờ) bù các phiên
--   chưa có dòng đăng nhập và ghi "hết phiên"/"thu hồi" trước khi bảng phiên tự xoá phiên cũ (30 ngày). Mỗi phiên tối đa một dòng đăng nhập và một dòng kết thúc
--   (hai chỉ mục duy nhất bên dưới) nên ghi lại nhiều lần, nhiều replica cùng lúc đều an toàn.
-- * otp_settings.access_log_months: thời hạn giữ nhật ký (tháng), Super admin đổi ở /platform/connect, không dưới 24. Quá hạn thì nhịp dọn xoá dòng cũ của
--   access_log và các dòng truy cập (đăng nhập/đăng xuất) cũ trong identity_audit.
-- Chỉ thêm bảng/cột/chỉ mục mới; chạy lại nhiều lần vẫn an toàn; api cũ không đọc/ghi các phần mới.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

CREATE TABLE IF NOT EXISTS connect_platform_schema.access_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scope varchar(10) NOT NULL CHECK (scope IN ('account', 'company')),
  event varchar(10) NOT NULL CHECK (event IN ('login', 'logout', 'expired', 'revoked')),
  identity_id uuid,
  tenant_id uuid,
  account_id uuid,
  session_id uuid,
  platform varchar(20) NOT NULL DEFAULT 'web',
  user_agent varchar(300) NOT NULL DEFAULT '',
  device varchar(120) NOT NULL DEFAULT '',
  ip varchar(64),
  reason varchar(40),
  created_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE connect_platform_schema.access_log IS 'Nhật ký truy cập của khách ERP Connect (đăng nhập, đăng xuất, hết phiên, thu hồi phiên; IP, thiết bị). Giữ theo otp_settings.access_log_months (tối thiểu 24 tháng)';
CREATE INDEX IF NOT EXISTS access_log_created_idx ON connect_platform_schema.access_log(created_at);
CREATE INDEX IF NOT EXISTS access_log_identity_idx ON connect_platform_schema.access_log(identity_id, created_at DESC) WHERE identity_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS access_log_tenant_idx ON connect_platform_schema.access_log(tenant_id, created_at DESC) WHERE tenant_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS access_log_account_idx ON connect_platform_schema.access_log(account_id, created_at DESC) WHERE account_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS access_log_login_uq ON connect_platform_schema.access_log(scope, session_id) WHERE event = 'login' AND session_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS access_log_end_uq ON connect_platform_schema.access_log(scope, session_id) WHERE event IN ('logout', 'expired', 'revoked') AND session_id IS NOT NULL;

ALTER TABLE connect_platform_schema.otp_settings ADD COLUMN IF NOT EXISTS access_log_months integer NOT NULL DEFAULT 24;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'otp_settings_access_log_months_check') THEN
    ALTER TABLE connect_platform_schema.otp_settings ADD CONSTRAINT otp_settings_access_log_months_check CHECK (access_log_months BETWEEN 24 AND 120);
  END IF;
END $$;
COMMENT ON COLUMN connect_platform_schema.otp_settings.access_log_months IS 'Giữ nhật ký truy cập của khách (tháng), tối thiểu 24 (NĐ 147/2024)';

-- Dọn dòng truy cập cũ của identity_audit theo thời gian.
CREATE INDEX IF NOT EXISTS identity_audit_created_idx ON connect_platform_schema.identity_audit(created_at);
