-- Trợ lý máy tính: chat ngay trong trợ lý (docs/desktop-assistant.md mục 5b). App dùng khoá thiết bị để xin một phiên web cho cửa sổ
-- chat của nó, người dùng không phải nhập lại mật khẩu.
--  · tenant_auth_sessions.desktop_device_id: phiên web do máy nào tạo (NULL = phiên đăng nhập thường, như cũ). Cột mới cho phép rỗng,
--    không đổi dữ liệu cũ, không đổi cách web/mobile đăng nhập.
--  · desktop_web_handoffs: mã dùng một lần (sống 60 giây, chỉ lưu băm) để WebView của app đổi lấy cookie phiên.
--  · Gỡ máy (revoked_at) thì mọi phiên web của máy đó bị thu hồi ngay, bằng trigger, nên mọi đường gỡ máy đều được phủ.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE identity_schema.tenant_auth_sessions
  ADD COLUMN IF NOT EXISTS desktop_device_id uuid REFERENCES identity_schema.desktop_devices(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS tenant_auth_sessions_desktop_device_idx
  ON identity_schema.tenant_auth_sessions (desktop_device_id) WHERE desktop_device_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS identity_schema.desktop_web_handoffs (
  code_hash char(64) PRIMARY KEY,
  device_id uuid NOT NULL REFERENCES identity_schema.desktop_devices(id) ON DELETE CASCADE,
  next_path varchar(300) NOT NULL CHECK (next_path LIKE '/desktop/chat%' OR next_path LIKE '/modules/procedure/desktop/xu-ly/%'),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_at timestamptz
);
CREATE INDEX IF NOT EXISTS desktop_web_handoffs_expiry_idx ON identity_schema.desktop_web_handoffs (expires_at);

CREATE OR REPLACE FUNCTION identity_schema.revoke_desktop_web_sessions() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.revoked_at IS NOT NULL AND OLD.revoked_at IS NULL THEN
    UPDATE identity_schema.tenant_auth_sessions
       SET revoked_at = NEW.revoked_at
     WHERE desktop_device_id = NEW.id AND revoked_at IS NULL;
    DELETE FROM identity_schema.desktop_web_handoffs WHERE device_id = NEW.id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS desktop_device_revoke_sessions ON identity_schema.desktop_devices;
CREATE TRIGGER desktop_device_revoke_sessions AFTER UPDATE OF revoked_at ON identity_schema.desktop_devices
  FOR EACH ROW EXECUTE FUNCTION identity_schema.revoke_desktop_web_sessions();
