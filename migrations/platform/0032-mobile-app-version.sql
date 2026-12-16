-- Phiên bản ứng dụng di động SVN ERP (Android, iOS) do quản trị nền tảng cấu hình ở /platform/mobile-app-version: app đọc công khai
-- GET /api/platform/v1/public/mobile-app-version để biết bản mới nhất, bản tối thiểu bắt buộc, link store, ghi chú phát hành.
-- * mobile_app_version: một dòng (id = TRUE). `config` là JSON đã kiểm ở máy chủ (theo nền tảng + cài đặt chung); `play_credentials`
--   là JSON service account Google Play đã MÃ HOÁ (AES-256-GCM, khoá MOBILE_APP_SECRET_KEY), chỉ ghi, không bao giờ trả về;
--   `detect_status` ghi kết quả lần tự phát hiện bản mới gần nhất theo nền tảng.
-- * mobile_app_push_runs: mỗi lượt "báo có bản mới" qua push, DUY NHẤT theo (nền tảng, phiên bản, build) để không gửi trùng;
--   build chưa biết (iOS tự phát hiện) lưu -1. mobile_app_push_tenants: tiến độ theo tenant, chạy lại bỏ qua tenant đã xong.
-- Số 0032 vì 0031 đã dùng ở nhánh SVN Connect. Chỉ thêm bảng mới trong `brand_schema`, không đổi bảng nào đang có; dữ liệu cũ: không có.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE SCHEMA IF NOT EXISTS brand_schema;

CREATE TABLE IF NOT EXISTS brand_schema.mobile_app_version (
  id boolean PRIMARY KEY DEFAULT TRUE,
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  play_credentials text,
  play_client_email text,
  detect_status jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_mobile_app_version_single_row CHECK (id),
  CONSTRAINT ck_mobile_app_version_config_object CHECK (jsonb_typeof(config) = 'object'),
  CONSTRAINT ck_mobile_app_version_detect_object CHECK (jsonb_typeof(detect_status) = 'object'),
  CONSTRAINT ck_mobile_app_version_play_size CHECK (play_credentials IS NULL OR char_length(play_credentials) <= 20000)
);

CREATE TABLE IF NOT EXISTS brand_schema.mobile_app_push_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  platform varchar(16) NOT NULL CHECK (platform IN ('android', 'ios')),
  version varchar(32) NOT NULL CHECK (version ~ '^[0-9]+(\.[0-9]+){0,3}$'),
  build integer NOT NULL DEFAULT -1 CHECK (build >= -1),
  required boolean NOT NULL DEFAULT false,
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 160),
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 500),
  store_url text NOT NULL CHECK (char_length(store_url) BETWEEN 1 AND 500),
  source varchar(16) NOT NULL CHECK (source IN ('manual', 'save', 'detect')),
  status varchar(16) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done')),
  requested_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  completed_at timestamptz,
  tenants_done integer NOT NULL DEFAULT 0 CHECK (tenants_done >= 0),
  devices_sent integer NOT NULL DEFAULT 0 CHECK (devices_sent >= 0),
  devices_failed integer NOT NULL DEFAULT 0 CHECK (devices_failed >= 0),
  devices_removed integer NOT NULL DEFAULT 0 CHECK (devices_removed >= 0),
  last_error text,
  CONSTRAINT uq_mobile_app_push_runs_version UNIQUE (platform, version, build)
);

CREATE INDEX IF NOT EXISTS idx_mobile_app_push_runs_pending
  ON brand_schema.mobile_app_push_runs (created_at)
  WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS brand_schema.mobile_app_push_tenants (
  run_id uuid NOT NULL REFERENCES brand_schema.mobile_app_push_runs(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL,
  sent integer NOT NULL DEFAULT 0 CHECK (sent >= 0),
  failed integer NOT NULL DEFAULT 0 CHECK (failed >= 0),
  removed integer NOT NULL DEFAULT 0 CHECK (removed >= 0),
  completed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (run_id, tenant_id)
);
