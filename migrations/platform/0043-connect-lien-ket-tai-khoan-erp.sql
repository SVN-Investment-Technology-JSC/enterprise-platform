-- 0043: ERP Connect — nhân viên ERP của công ty A làm khách của công ty B bằng CHÍNH tài khoản ERP (docs/connect-tai-khoan-erp.md).
-- * connect_identity_erp_links: một người dùng ERP (tenant A + core_schema.users.id ở DB của A) ↔ một danh tính khách (connect_identities). Tạo lần đầu khi người dùng ERP
--   nhận một lời mời Connect của doanh nghiệp khác (link/QR/mã) lúc đang đăng nhập ERP. Danh tính tạo kiểu "không số điện thoại" (cột số đã cho phép rỗng từ 0036),
--   tên lấy từ hồ sơ ERP. Hội thoại vẫn nằm ở DB của doanh nghiệp mời (B); bảng này chỉ là chỉ mục định tuyến, không chứa nội dung.
-- * Mỗi người dùng ERP tối đa MỘT liên kết đang hiệu lực, mỗi danh tính tối đa MỘT liên kết đang hiệu lực (hai chỉ mục duy nhất có điều kiện). Thu hồi = đặt `revoked_at`
--   (giữ dòng để tra lại); liên kết mới tạo dòng mới.
-- Chỉ thêm bảng/chỉ mục mới; chạy lại nhiều lần vẫn an toàn; api cũ không đọc/ghi bảng này. Chạy TRƯỚC khi đưa api mới lên (api mới chưa có bảng thì các route
-- `/api/platform/v1/connect/partner/*` trả 503, mọi luồng cũ không đổi).
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS connect_platform_schema.connect_identity_erp_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  identity_id uuid NOT NULL REFERENCES connect_platform_schema.connect_identities(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES tenancy_schema.tenants(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);
COMMENT ON TABLE connect_platform_schema.connect_identity_erp_links IS 'Người dùng ERP (tenant_id + user_id của core_schema.users ở DB tenant đó) dùng chính tài khoản ERP làm khách ERP Connect của doanh nghiệp khác';
COMMENT ON COLUMN connect_platform_schema.connect_identity_erp_links.tenant_id IS 'Doanh nghiệp của người dùng ERP (công ty A), không phải doanh nghiệp mời';
COMMENT ON COLUMN connect_platform_schema.connect_identity_erp_links.user_id IS 'core_schema.users.id ở DB của tenant_id (không có khoá ngoại vì khác DB)';
COMMENT ON COLUMN connect_platform_schema.connect_identity_erp_links.revoked_at IS 'Liên kết đã thu hồi lúc nào; null = đang hiệu lực';

CREATE UNIQUE INDEX IF NOT EXISTS connect_identity_erp_links_user_uq ON connect_platform_schema.connect_identity_erp_links(tenant_id, user_id) WHERE revoked_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS connect_identity_erp_links_identity_uq ON connect_platform_schema.connect_identity_erp_links(identity_id) WHERE revoked_at IS NULL;
