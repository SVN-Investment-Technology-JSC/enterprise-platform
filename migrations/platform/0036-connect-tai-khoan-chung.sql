-- 0036: SVN Connect: TÀI KHOẢN KHÁCH DÙNG CHUNG (hợp đồng packages/contracts/connect/src/lib/connect-account.ts, docs/svn-connect-mau/w0.md).
-- * connect_identities trở thành tài khoản: số điện thoại CHƯA xác minh được phép (phone_verified_at null; danh tính OTP cũ giữ nguyên là đã xác minh), mật khẩu
--   (scrypt như mật khẩu nhân viên), khoá tạm sau nhiều lần sai, ảnh đại diện, chức danh, ngôn ngữ, quyền riêng tư (jsonb), thoả thuận đã đồng ý, vùng Cá nhân
--   đã bật chưa (`personal_enabled_at`, phần Cá nhân ghi), xoá tài khoản (`deleted_at`, trạng thái 'left', số điện thoại được giải phóng nên hai cột số bỏ NOT NULL).
-- * connect_identity_tenants: lưu vết người mời ("Có người mời → Lưu vết"): ai mời (nhân viên/khách/link công ty), qua đâu (link/QR/mã/nhân viên thêm), lúc nào.
-- * connect_identity_sessions: nguồn phiên (đăng ký/đăng nhập/nhận tài khoản/chuyển từ ERP/OTP), thiết bị đã bật mở khoá bằng vân tay/Face ID (app giữ bí mật).
-- * invite_short_codes: mã mời gõ tay (vd. ABC-7K2Q) → doanh nghiệp + lời mời, chỉ lưu sha256 của mã; hết hạn cùng lời mời.
-- * account_terms: "Thoả thuận ứng dụng" (tiêu đề, nội dung, phiên bản) do Super admin sửa; chưa có dòng thì máy chủ dùng nội dung mặc định.
-- Chỉ thêm cột có thể rỗng/có mặc định, bỏ NOT NULL của hai cột số (không đổi dữ liệu), thêm bảng mới; chạy lại nhiều lần vẫn an toàn; api cũ không đọc cột mới.
-- Chạy TRƯỚC khi đưa api mới lên (api mới vẫn chạy khi chưa có bảng mã mời ngắn/thoả thuận: không cấp mã ngắn, dùng thoả thuận mặc định).
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE connect_platform_schema.connect_identities ALTER COLUMN phone_e164 DROP NOT NULL;
ALTER TABLE connect_platform_schema.connect_identities ALTER COLUMN phone_hash DROP NOT NULL;
ALTER TABLE connect_platform_schema.connect_identities
  ADD COLUMN IF NOT EXISTS password_hash text,
  ADD COLUMN IF NOT EXISTS password_set_at timestamptz,
  ADD COLUMN IF NOT EXISTS failed_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS locked_until timestamptz,
  ADD COLUMN IF NOT EXISTS avatar_key text,
  ADD COLUMN IF NOT EXISTS avatar_version integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS job_title varchar(80),
  ADD COLUMN IF NOT EXISTS language varchar(5) NOT NULL DEFAULT 'vi',
  ADD COLUMN IF NOT EXISTS privacy jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS terms_version varchar(40),
  ADD COLUMN IF NOT EXISTS terms_accepted_at timestamptz,
  ADD COLUMN IF NOT EXISTS personal_enabled_at timestamptz,
  ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
COMMENT ON COLUMN connect_platform_schema.connect_identities.phone_verified_at IS 'Số đã xác minh bằng OTP lúc nào; null = số khách tự khai (đăng ký bằng mật khẩu), KHÔNG dùng để gộp tài khoản';
COMMENT ON COLUMN connect_platform_schema.connect_identities.password_hash IS 'Mật khẩu đăng nhập (scrypt, như mật khẩu nhân viên); null = chưa đặt (danh tính OTP cũ)';
COMMENT ON COLUMN connect_platform_schema.connect_identities.privacy IS 'ConnectAccountPrivacy (thiếu khoá = mặc định); bản sao ở connect_schema.customer_accounts.privacy của từng doanh nghiệp';
COMMENT ON COLUMN connect_platform_schema.connect_identities.personal_enabled_at IS 'Vùng Cá nhân đã bật (có dữ liệu cá nhân) từ lúc nào; có thì không đặt lại mật khẩu qua link doanh nghiệp được';
COMMENT ON COLUMN connect_platform_schema.connect_identities.deleted_at IS 'Khách tự xoá tài khoản lúc nào (status = left, số điện thoại đã giải phóng)';

ALTER TABLE connect_platform_schema.connect_identity_tenants
  ADD COLUMN IF NOT EXISTS invited_by_kind varchar(16),
  ADD COLUMN IF NOT EXISTS invited_by_id uuid,
  ADD COLUMN IF NOT EXISTS invited_by_name varchar(120),
  ADD COLUMN IF NOT EXISTS invited_via varchar(16),
  ADD COLUMN IF NOT EXISTS invited_at timestamptz,
  ADD COLUMN IF NOT EXISTS left_at timestamptz;
COMMENT ON COLUMN connect_platform_schema.connect_identity_tenants.invited_by_kind IS 'Người mời: staff | customer | company_link (QR/link chung); null = trước 0036';

ALTER TABLE connect_platform_schema.connect_identity_sessions
  ADD COLUMN IF NOT EXISTS source varchar(16),
  ADD COLUMN IF NOT EXISTS device_label varchar(120),
  ADD COLUMN IF NOT EXISTS biometric_enabled_at timestamptz;
COMMENT ON COLUMN connect_platform_schema.connect_identity_sessions.source IS 'Lối vào tạo phiên tài khoản: otp | password | register | claim | handoff | upgrade; null = trước 0036';
COMMENT ON COLUMN connect_platform_schema.connect_identity_sessions.biometric_enabled_at IS 'Máy của phiên này bật mở khoá bằng vân tay/Face ID (app tự giữ bí mật, máy chủ chỉ ghi nhận để liệt kê)';

CREATE TABLE IF NOT EXISTS connect_platform_schema.invite_short_codes (
  code_hash char(64) PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenancy_schema.tenants(id) ON DELETE CASCADE,
  invitation_id uuid NOT NULL,
  kind varchar(20) NOT NULL,
  path_kind varchar(8) NOT NULL DEFAULT 'moi' CHECK (path_kind IN ('moi', 'chung', 'nhom')),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS invite_short_codes_invitation_idx ON connect_platform_schema.invite_short_codes(tenant_id, invitation_id);
CREATE INDEX IF NOT EXISTS invite_short_codes_expires_idx ON connect_platform_schema.invite_short_codes(expires_at);
COMMENT ON TABLE connect_platform_schema.invite_short_codes IS 'Mã mời gõ tay (sha256 của dạng chuẩn ABC-7K2Q) → doanh nghiệp + lời mời; đối chiếu thật luôn ở DB doanh nghiệp';

CREATE TABLE IF NOT EXISTS connect_platform_schema.account_terms (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  version varchar(40) NOT NULL,
  title varchar(160) NOT NULL,
  body text NOT NULL,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE connect_platform_schema.account_terms IS 'Thoả thuận ứng dụng của khách SVN Connect (Super admin sửa); đăng ký/nhận tài khoản phải đồng ý đúng phiên bản hiện hành';
