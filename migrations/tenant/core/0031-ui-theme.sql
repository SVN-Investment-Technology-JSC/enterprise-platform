-- 0031: Giao diện (style) dùng chung của công ty: font, cỡ chữ, màu sắc, tiêu đề và ô bảng, đồng bộ cho mọi phân hệ.
-- Mỗi DB tenant chỉ có đúng một dòng (id luôn là true). `overrides` là các mục công ty đã đổi so với mặc định của hệ thống,
-- dạng { "thSize": "13", "accent": "#ffc90a", ... }; máy chủ kiểm từng giá trị trước khi ghi (xem contracts-identity/ui-theme).
-- Chỉ thêm bảng mới; chạy lại nhiều lần vẫn an toàn. Bản app cũ không đọc bảng này.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS core_schema.ui_theme (
    id          BOOLEAN PRIMARY KEY DEFAULT TRUE,
    overrides   JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_by  UUID,
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_ui_theme_single_row CHECK (id),
    CONSTRAINT ck_ui_theme_object CHECK (jsonb_typeof(overrides) = 'object')
);
