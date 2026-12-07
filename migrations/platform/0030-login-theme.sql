-- Giao diện trang đăng nhập chung của toàn nền tảng (/login và /login/admin), do quản trị nền tảng chỉnh ở /platform/login-theme.
-- Một dòng duy nhất (id = TRUE); `overrides` là JSON các mục đã đổi so với mặc định trong code (màu, chữ, cờ bật tắt), vắng hàng
-- hoặc `{}` nghĩa là dùng mặc định. Máy chủ kiểm từng giá trị trước khi ghi và trước khi trả về. Số 0030 để tránh trùng nhánh hạn mức
-- đang dùng 0019/0020. Chỉ thêm bảng mới trong `brand_schema`, không đổi bảng nào đang có; dữ liệu cũ: không có.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS brand_schema.login_theme (
  id boolean PRIMARY KEY DEFAULT TRUE,
  overrides jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_login_theme_single_row CHECK (id),
  CONSTRAINT ck_login_theme_object CHECK (jsonb_typeof(overrides) = 'object')
);
