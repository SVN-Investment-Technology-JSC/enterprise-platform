-- 0037: SVN Connect theo mẫu — phần W7: VÙNG "CÁ NHÂN" của khách (docs/svn-connect-mau/w7-ca-nhan.md, hợp đồng packages/contracts/connect/src/lib/connect-personal.ts).
-- Dữ liệu cá nhân (bạn bè, nhóm cá nhân, nhật ký, tệp chuyển tạm) nằm ở MỘT DB riêng của "tenant hệ thống" ẩn (mã `ca-nhan`), không thuộc doanh nghiệp nào, không có
-- người dùng ERP nào. Migration này chỉ thêm chỗ ghi nhận; tenant hệ thống được dựng MỘT LẦN bằng script `scripts/connect-personal-space-provision.mjs` (idempotent).
-- * tenancy_schema.tenants.system_kind: đánh dấu tenant hệ thống ('connect_personal'); null = doanh nghiệp thường. Super admin ẩn tenant hệ thống khỏi danh sách.
-- * connect_platform_schema.personal_space: cấu hình một dòng (tenant của vùng cá nhân + thông số Super admin chỉnh: hạn giữ tệp, giới hạn bạn bè/nhóm/ảnh...).
-- * connect_platform_schema.personal_accounts: tài khoản dùng chung → tài khoản khách trong DB vùng cá nhân (tạo khi dùng Cá nhân lần đầu). KHÔNG ghi vào
--   connect_identity_tenants để vùng cá nhân không lẫn vào danh sách "Công việc" (doanh nghiệp), hạn mức hay quên mật khẩu theo doanh nghiệp.
-- Chỉ thêm cột có thể rỗng và bảng mới; chạy lại nhiều lần vẫn an toàn; api cũ không đọc các cột/bảng mới. Không gán quyền cho ai.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE tenancy_schema.tenants ADD COLUMN IF NOT EXISTS system_kind varchar(32);
COMMENT ON COLUMN tenancy_schema.tenants.system_kind IS 'Tenant hệ thống (không phải doanh nghiệp): connect_personal = vùng Cá nhân của SVN Connect; null = doanh nghiệp thường';

CREATE TABLE IF NOT EXISTS connect_platform_schema.personal_space (
  id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  tenant_id uuid UNIQUE REFERENCES tenancy_schema.tenants(id),
  -- Thông số do Super admin chỉnh (`ConnectPersonalSpaceSettings`); thiếu khoá = mặc định trong code.
  settings jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE connect_platform_schema.personal_space IS 'Vùng Cá nhân của SVN Connect: tenant hệ thống chứa dữ liệu cá nhân + cấu hình Super admin (một dòng)';
INSERT INTO connect_platform_schema.personal_space (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS connect_platform_schema.personal_accounts (
  identity_id uuid PRIMARY KEY REFERENCES connect_platform_schema.connect_identities(id) ON DELETE CASCADE,
  customer_account_id uuid NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- Đã xoá dữ liệu cá nhân (tài khoản bị xoá): bài nhật ký, bạn bè, thành viên nhóm, tệp chuyển tạm.
  purged_at timestamptz
);
COMMENT ON TABLE connect_platform_schema.personal_accounts IS 'Tài khoản dùng chung → tài khoản khách trong DB vùng Cá nhân (không phải doanh nghiệp)';
CREATE INDEX IF NOT EXISTS personal_accounts_unpurged_idx ON connect_platform_schema.personal_accounts(identity_id) WHERE purged_at IS NULL;
