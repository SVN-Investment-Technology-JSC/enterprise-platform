-- Trợ lý máy tính SVN ERP (Windows): liên kết máy với tài khoản bằng luồng "device authorization".
--  · desktop_link_requests: yêu cầu liên kết do app xin (chưa đăng nhập); người dùng đã đăng nhập duyệt bằng mã ngắn (user_code).
--    Mã bí mật của app (device_code) chỉ lưu băm. Hết hạn sau 10 phút, dọn khi có yêu cầu mới.
--  · desktop_devices: máy đã liên kết. Khoá thiết bị chỉ lưu băm SHA-256, trả cho app đúng một lần. Gỡ máy = revoked_at.
-- Bảng mới, không có dữ liệu cũ. Không đụng bảng phiên của web/mobile.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS identity_schema.desktop_link_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  device_code_hash char(64) NOT NULL UNIQUE,
  user_code varchar(16) NOT NULL,
  device_name varchar(120) NOT NULL,
  app_version varchar(32),
  os varchar(32),
  status varchar(12) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'denied', 'consumed')),
  tenant_id uuid REFERENCES tenancy_schema.tenants(id) ON DELETE CASCADE,
  core_user_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  approved_at timestamptz,
  expires_at timestamptz NOT NULL,
  CONSTRAINT desktop_link_approved_owner CHECK (status NOT IN ('approved', 'consumed') OR (tenant_id IS NOT NULL AND core_user_id IS NOT NULL))
);

-- Mã ngắn chỉ cần duy nhất trong số yêu cầu còn chờ.
CREATE UNIQUE INDEX IF NOT EXISTS desktop_link_requests_pending_code_idx
  ON identity_schema.desktop_link_requests (user_code) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS desktop_link_requests_expiry_idx
  ON identity_schema.desktop_link_requests (expires_at);

CREATE TABLE IF NOT EXISTS identity_schema.desktop_devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenancy_schema.tenants(id) ON DELETE CASCADE,
  core_user_id uuid NOT NULL,
  token_hash char(64) NOT NULL UNIQUE,
  device_name varchar(120) NOT NULL,
  app_version varchar(32),
  os varchar(32),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz,
  revoked_at timestamptz
);

CREATE INDEX IF NOT EXISTS desktop_devices_user_idx
  ON identity_schema.desktop_devices (tenant_id, core_user_id) WHERE revoked_at IS NULL;

-- Tenant đang xoá thì không được liên kết máy mới (cùng luật với phiên đăng nhập).
DROP TRIGGER IF EXISTS desktop_device_lifecycle ON identity_schema.desktop_devices;
CREATE TRIGGER desktop_device_lifecycle BEFORE INSERT ON identity_schema.desktop_devices
FOR EACH ROW EXECUTE FUNCTION tenancy_schema.require_usable_tenant();
