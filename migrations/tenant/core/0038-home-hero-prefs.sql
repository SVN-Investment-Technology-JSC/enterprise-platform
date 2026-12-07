-- Tuỳ chỉnh khối chào ở Trang chủ (màu nền, màu chữ, cỡ chữ, font): lưu theo người dùng để đồng bộ web và mobile,
-- cộng một dòng mặc định chung của công ty (scope_key = 'company', user_id rỗng). `settings` chỉ chứa những mục đã đổi so với
-- mặc định, dạng { "bgFrom": "#072144", "titleSize": 28, ... }; máy chủ kiểm từng giá trị trước khi ghi
-- (xem contracts-identity/home-hero). Xoá người dùng thì xoá theo tuỳ chỉnh của họ.
-- Chỉ thêm bảng mới; chạy lại nhiều lần vẫn an toàn. Bản app cũ không đọc bảng này.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS core_schema.home_hero_prefs (
    scope_key   TEXT PRIMARY KEY,
    user_id     UUID REFERENCES core_schema.users(id) ON DELETE CASCADE,
    settings    JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_by  UUID,
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_home_hero_prefs_scope CHECK (
        (scope_key = 'company' AND user_id IS NULL)
        OR (user_id IS NOT NULL AND scope_key = 'user:' || user_id::text)
    ),
    CONSTRAINT ck_home_hero_prefs_object CHECK (jsonb_typeof(settings) = 'object')
);
