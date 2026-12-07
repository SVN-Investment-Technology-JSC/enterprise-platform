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

-- === Cấu hình mọi tầng ở super admin (không hằng số cứng trong code) ================================================
-- Thứ tự: ghi đè tenant > gói > mặc định hệ thống (các bảng dưới, sửa được) > hằng khởi tạo trong code (chỉ khi chưa có dòng).

-- Cờ của gói: tài nguyên/tính năng KHÔNG được khai báo rõ trong gói đều coi là không giới hạn / bật, thay vì rơi xuống
-- mặc định hệ thống. Nhờ vậy tenant đang chạy ở gói `full` không bao giờ bị ảnh hưởng khi mặc định hệ thống đổi hoặc khi
-- danh mục có tài nguyên/tính năng mới.
ALTER TABLE subscription_schema.plans
  ADD COLUMN IF NOT EXISTS unlimited_by_default boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS subscription_schema.platform_limit_defaults (
  resource_key varchar(100) PRIMARY KEY,
  mode varchar(16) NOT NULL CHECK (mode IN ('limited', 'unlimited', 'blocked')),
  limit_value integer NOT NULL DEFAULT 0 CHECK (limit_value >= 0),
  enforcement varchar(16) NOT NULL DEFAULT 'hard' CHECK (enforcement IN ('hard', 'soft')),
  overage_unit_price numeric(14,2) CHECK (overage_unit_price IS NULL OR overage_unit_price >= 0),
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS subscription_schema.platform_feature_defaults (
  feature_key varchar(100) PRIMARY KEY,
  enabled boolean NOT NULL,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Hành vi mặc định toàn hệ thống (một dòng): ngưỡng cảnh báo %, việc làm khi hết dùng thử, gói dự phòng.
CREATE TABLE IF NOT EXISTS subscription_schema.platform_limit_settings (
  id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  warn_percent smallint CHECK (warn_percent BETWEEN 1 AND 100),
  on_trial_expired varchar(20) CHECK (on_trial_expired IN ('warn', 'block_create', 'fallback_plan')),
  fallback_plan_key varchar(100),
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Cấu hình riêng từng tenant; cột NULL = theo mặc định hệ thống.
CREATE TABLE IF NOT EXISTS subscription_schema.tenant_limit_settings (
  tenant_id uuid PRIMARY KEY REFERENCES tenancy_schema.tenants(id) ON DELETE CASCADE,
  warn_percent smallint CHECK (warn_percent BETWEEN 1 AND 100),
  on_trial_expired varchar(20) CHECK (on_trial_expired IN ('warn', 'block_create', 'fallback_plan')),
  fallback_plan_key varchar(100),
  custom_limit_message text,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Liên hệ quản trị riêng từng tenant; trường NULL lấy của hệ thống (platform_support_contact).
CREATE TABLE IF NOT EXISTS subscription_schema.tenant_support_contact_overrides (
  tenant_id uuid PRIMARY KEY REFERENCES tenancy_schema.tenants(id) ON DELETE CASCADE,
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

-- === Giữ nguyên tenant đang chạy ====================================================================================
-- Gói `full` (không giới hạn) và "grandfather": MỌI tenant đã tồn tại lúc chạy migration mà chưa có dòng subscriptions
-- được gắn gói này, để việc đổi mặc định hệ thống về sau không đụng tới họ. Chỉ THÊM dòng; tenant đã có subscription,
-- và tenant tạo sau này, không bị đụng (tenant mới theo mặc định hệ thống). Chạy lại không đổi gì: chỉ làm một lần, ở lần
-- gói `full` chưa tồn tại.
--
-- Dung lượng giữ nguyên mức hiện tại 50 GB chặn cứng (Kho đang áp mặc định này) bằng một dòng plan_limits rõ ràng; muốn
-- nâng thì sửa dòng này hoặc đặt ghi đè cho tenant. Mọi thứ còn lại do cờ unlimited_by_default nên không giới hạn / bật.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM subscription_schema.plans WHERE key = 'full') THEN
    INSERT INTO subscription_schema.plans (id, key, name, description, version, status, unlimited_by_default)
    VALUES ('c0000000-0000-4000-8000-000000000003', 'full', 'Đầy đủ (không giới hạn)',
            'Mọi hạn mức không giới hạn và mọi tính năng bật, trừ dung lượng giữ 50 GB như trước. Dành cho công ty đang vận hành.',
            1, 'active', true)
    ON CONFLICT (id) DO NOTHING;

    INSERT INTO subscription_schema.plan_limits (id, plan_id, resource_key, limit_value, enforcement, mode)
    VALUES ('c1000000-0000-4000-8000-000000000007', 'c0000000-0000-4000-8000-000000000003', 'storage_gb', 50, 'hard', 'limited')
    ON CONFLICT DO NOTHING;

    INSERT INTO subscription_schema.subscriptions (id, tenant_id, plan_id, status, starts_at, trial_ends_at)
    SELECT gen_random_uuid(), t.id, 'c0000000-0000-4000-8000-000000000003', 'active', now(), NULL
      FROM tenancy_schema.tenants t
     WHERE NOT EXISTS (SELECT 1 FROM subscription_schema.subscriptions s WHERE s.tenant_id = t.id)
       AND EXISTS (SELECT 1 FROM subscription_schema.plans WHERE id = 'c0000000-0000-4000-8000-000000000003' AND key = 'full');
  END IF;
END $$;
