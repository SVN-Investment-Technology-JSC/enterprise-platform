-- Hạn mức và tính năng theo tenant (docs/gioi-han-tenant.md).
--
-- Mở rộng gói (plan_limits có chế độ giới hạn / không giới hạn / chặn và đơn giá phần vượt, plan_features), thêm ghi đè
-- riêng từng tenant (tenant_limit_overrides, tenant_feature_overrides), đơn giá cho gói mua thêm, và ngày hết thử cho
-- đăng ký gói.
--
-- KHÔNG gieo giới hạn mới nào vào gói: tenant đang chạy (Savina, An Phát) không được bị chặn khi nâng cấp hệ thống. Tenant
-- chưa gắn gói thì không giới hạn (trừ dung lượng, giữ 50 GB ở tầng ứng dụng). Gói chỉ bị giới hạn khi super admin đặt.
--
-- 0008 chưa từng chạy qua migrator nên file này tự bảo đảm các cột của `plans` (version, description, updated_at) và tạo
-- `plan_limits` nếu chưa có (giống 0009); mọi câu lệnh chạy lại được và không đụng dữ liệu cũ.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE subscription_schema.plans
  ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS description text,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

CREATE TABLE IF NOT EXISTS subscription_schema.plan_limits (
  id uuid PRIMARY KEY,
  plan_id uuid NOT NULL REFERENCES subscription_schema.plans(id) ON DELETE CASCADE,
  resource_key varchar(100) NOT NULL,
  limit_value integer NOT NULL,
  enforcement varchar(32) NOT NULL DEFAULT 'hard' CHECK (enforcement IN ('hard', 'soft')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (plan_id, resource_key)
);

-- Chế độ của mức: `limited` dùng `limit_value`; `unlimited` và `blocked` bỏ qua `limit_value` (lưu 0, không cần nhập).
ALTER TABLE subscription_schema.plan_limits
  ADD COLUMN IF NOT EXISTS mode varchar(16) NOT NULL DEFAULT 'limited',
  ADD COLUMN IF NOT EXISTS overage_unit_price numeric(14,2);
ALTER TABLE subscription_schema.plan_limits ALTER COLUMN limit_value SET DEFAULT 0;

DO $$ BEGIN
  ALTER TABLE subscription_schema.plan_limits ADD CONSTRAINT plan_limits_mode_check
    CHECK (mode IN ('limited', 'unlimited', 'blocked'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE subscription_schema.plan_limits ADD CONSTRAINT plan_limits_overage_price_check
    CHECK (overage_unit_price IS NULL OR overage_unit_price >= 0);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE INDEX IF NOT EXISTS plan_limits_plan_idx ON subscription_schema.plan_limits(plan_id);

-- Tính năng bật / tắt theo gói. Gói không khai báo tính năng nào thì tính năng đó bật (mặc định của danh mục).
CREATE TABLE IF NOT EXISTS subscription_schema.plan_features (
  plan_id uuid NOT NULL REFERENCES subscription_schema.plans(id) ON DELETE CASCADE,
  feature_key varchar(100) NOT NULL,
  enabled boolean NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (plan_id, feature_key)
);

-- Ghi đè hạn mức theo tenant: thắng gói. `expires_at` đã qua thì bỏ qua (quay về gói / mặc định).
CREATE TABLE IF NOT EXISTS subscription_schema.tenant_limit_overrides (
  tenant_id uuid NOT NULL REFERENCES tenancy_schema.tenants(id) ON DELETE CASCADE,
  resource_key varchar(100) NOT NULL,
  mode varchar(16) NOT NULL CHECK (mode IN ('limited', 'unlimited', 'blocked')),
  limit_value integer NOT NULL DEFAULT 0 CHECK (limit_value >= 0),
  enforcement varchar(16) NOT NULL DEFAULT 'hard' CHECK (enforcement IN ('hard', 'soft')),
  overage_unit_price numeric(14,2) CHECK (overage_unit_price IS NULL OR overage_unit_price >= 0),
  expires_at timestamptz,
  note text,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, resource_key)
);

CREATE TABLE IF NOT EXISTS subscription_schema.tenant_feature_overrides (
  tenant_id uuid NOT NULL REFERENCES tenancy_schema.tenants(id) ON DELETE CASCADE,
  feature_key varchar(100) NOT NULL,
  enabled boolean NOT NULL,
  expires_at timestamptz,
  note text,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, feature_key)
);

-- Gói mua thêm có đơn giá (VND mỗi đơn vị, theo tháng hoặc một lần); NULL = tặng.
ALTER TABLE subscription_schema.tenant_limit_addons
  ADD COLUMN IF NOT EXISTS unit_price numeric(14,2),
  ADD COLUMN IF NOT EXISTS price_period varchar(16) NOT NULL DEFAULT 'monthly';

DO $$ BEGIN
  ALTER TABLE subscription_schema.tenant_limit_addons ADD CONSTRAINT tenant_limit_addons_price_check
    CHECK (unit_price IS NULL OR unit_price >= 0);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE subscription_schema.tenant_limit_addons ADD CONSTRAINT tenant_limit_addons_price_period_check
    CHECK (price_period IN ('monthly', 'once'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE subscription_schema.subscriptions
  ADD COLUMN IF NOT EXISTS trial_ends_at timestamptz;

-- Thông tin liên hệ quản trị nền tảng (một dòng, id cố định) để giao diện công ty hiện bảng "Liên hệ quản trị" khi hết
-- hạn dùng thử, hết hạn mức hoặc tính năng bị tắt. Chưa có dòng nào thì coi như chưa cấu hình (mọi trường rỗng).
CREATE TABLE IF NOT EXISTS subscription_schema.platform_support_contact (
  id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  display_name varchar(160),
  phone varchar(40),
  email varchar(255),
  zalo varchar(80),
  website varchar(255),
  working_hours varchar(200),
  message text,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);
