-- 0044: Nhật ký hoạt động — phần nền tảng (docs/nhat-ky-hoat-dong.md).
-- * audit_schema.audit_settings: mặc định toàn hệ thống do Super admin đặt: thời hạn lưu (tháng, tối thiểu 24 theo Luật An ninh mạng 2018,
--   NĐ 53/2022, NĐ 147/2024 — lưu thông tin đăng nhập/đăng xuất/IP tối thiểu 2 năm), số tháng giữ trong DB trước khi chuyển kho lưu trữ,
--   ngưỡng cảnh báo bất thường (đăng nhập sai liên tiếp, xuất dữ liệu nhiều).
-- * audit_schema.tenant_audit_settings: ghi đè theo từng doanh nghiệp (null = theo mặc định).
-- * audit_schema.audit_logs (nhật ký cấp nền tảng: thao tác của Super admin, đăng nhập sai không xác định được doanh nghiệp): thêm cột
--   người làm, IP, thiết bị, kết quả, nhãn; trigger chỉ cho thêm — xoá chỉ được khi đang xoá hẳn tenant (job xoá tenant chạy) hoặc phiên
--   bảo trì (`SET LOCAL audit.maintenance = 'on'`, job dọn quá hạn).
-- Chỉ thêm bảng/cột/trigger mới; chạy lại nhiều lần vẫn an toàn; app cũ vẫn ghi/xoá được như trước (cột mới có mặc định, luồng xoá tenant được miễn).
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

CREATE TABLE IF NOT EXISTS audit_schema.audit_settings (
  id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  retention_months integer NOT NULL DEFAULT 24 CHECK (retention_months BETWEEN 24 AND 120),
  hot_months integer NOT NULL DEFAULT 24 CHECK (hot_months BETWEEN 3 AND 120),
  failed_login_threshold integer NOT NULL DEFAULT 5 CHECK (failed_login_threshold BETWEEN 3 AND 100),
  failed_login_window_minutes integer NOT NULL DEFAULT 15 CHECK (failed_login_window_minutes BETWEEN 1 AND 1440),
  export_threshold_per_hour integer NOT NULL DEFAULT 20 CHECK (export_threshold_per_hour BETWEEN 1 AND 10000),
  new_device_alert boolean NOT NULL DEFAULT true,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT audit_settings_hot_le_retention CHECK (hot_months <= retention_months)
);
COMMENT ON TABLE audit_schema.audit_settings IS 'Mặc định nhật ký hoạt động của toàn hệ thống (Super admin): thời hạn lưu, số tháng giữ trong DB, ngưỡng cảnh báo';
INSERT INTO audit_schema.audit_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS audit_schema.tenant_audit_settings (
  tenant_id uuid PRIMARY KEY REFERENCES tenancy_schema.tenants(id) ON DELETE CASCADE,
  retention_months integer CHECK (retention_months IS NULL OR retention_months BETWEEN 24 AND 120),
  hot_months integer CHECK (hot_months IS NULL OR hot_months BETWEEN 3 AND 120),
  failed_login_threshold integer CHECK (failed_login_threshold IS NULL OR failed_login_threshold BETWEEN 3 AND 100),
  failed_login_window_minutes integer CHECK (failed_login_window_minutes IS NULL OR failed_login_window_minutes BETWEEN 1 AND 1440),
  export_threshold_per_hour integer CHECK (export_threshold_per_hour IS NULL OR export_threshold_per_hour BETWEEN 1 AND 10000),
  new_device_alert boolean,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE audit_schema.tenant_audit_settings IS 'Ghi đè cấu hình nhật ký hoạt động theo doanh nghiệp (null = theo audit_settings)';

ALTER TABLE audit_schema.audit_logs ADD COLUMN IF NOT EXISTS actor_kind varchar(20);
ALTER TABLE audit_schema.audit_logs ADD COLUMN IF NOT EXISTS actor_name varchar(200);
ALTER TABLE audit_schema.audit_logs ADD COLUMN IF NOT EXISTS category varchar(24);
ALTER TABLE audit_schema.audit_logs ADD COLUMN IF NOT EXISTS label varchar(300);
ALTER TABLE audit_schema.audit_logs ADD COLUMN IF NOT EXISTS outcome varchar(16);
ALTER TABLE audit_schema.audit_logs ADD COLUMN IF NOT EXISTS ip varchar(64);
ALTER TABLE audit_schema.audit_logs ADD COLUMN IF NOT EXISTS user_agent varchar(400);
ALTER TABLE audit_schema.audit_logs ADD COLUMN IF NOT EXISTS device varchar(160);
ALTER TABLE audit_schema.audit_logs ADD COLUMN IF NOT EXISTS route varchar(400);
ALTER TABLE audit_schema.audit_logs ADD COLUMN IF NOT EXISTS status smallint;
CREATE INDEX IF NOT EXISTS audit_logs_created_idx ON audit_schema.audit_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS audit_logs_actor_idx ON audit_schema.audit_logs (actor_id, created_at DESC) WHERE actor_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS audit_logs_tenant_idx ON audit_schema.audit_logs (tenant_id, created_at DESC) WHERE tenant_id IS NOT NULL;

CREATE OR REPLACE FUNCTION audit_schema.audit_logs_block_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF coalesce(current_setting('audit.maintenance', true), '') = 'on' THEN
    IF TG_LEVEL = 'STATEMENT' THEN RETURN NULL; END IF;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  -- Xoá hẳn một tenant (TenantDeletionService) dọn luôn nhật ký nền tảng của tenant đó.
  IF TG_OP = 'DELETE' AND OLD.tenant_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM integration_schema.tenant_deletion_jobs j
     WHERE j.tenant_id = OLD.tenant_id AND j.status IN ('pending', 'processing')
  ) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Nhật ký nền tảng chỉ được thêm, không được sửa hay xoá (%).', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END $$;

DROP TRIGGER IF EXISTS audit_logs_no_change ON audit_schema.audit_logs;
CREATE TRIGGER audit_logs_no_change
  BEFORE UPDATE OR DELETE ON audit_schema.audit_logs
  FOR EACH ROW EXECUTE FUNCTION audit_schema.audit_logs_block_change();
DROP TRIGGER IF EXISTS audit_logs_no_truncate ON audit_schema.audit_logs;
CREATE TRIGGER audit_logs_no_truncate
  BEFORE TRUNCATE ON audit_schema.audit_logs
  FOR EACH STATEMENT EXECUTE FUNCTION audit_schema.audit_logs_block_change();
