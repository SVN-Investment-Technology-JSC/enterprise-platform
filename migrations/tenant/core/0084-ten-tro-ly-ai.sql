-- 0084: Tên và ảnh đại diện của Trợ lý AI theo công ty (mặc định "ERP AI" + icon chung). Quản trị công ty đổi ở Giao diện → Trợ lý AI,
-- super admin đổi cho từng công ty ở trang tenant; web, mobile, trợ lý máy tính cùng đọc `GET /api/platform/v1/assistant-identity`.
-- Mỗi DB tenant chỉ có đúng một dòng (id luôn là true). `name` NULL = dùng tên mặc định. Ảnh nằm ở kho S3 của tenant
-- (`tenants/<id>/core/assistant/…`), cột `avatar_key` NULL = chưa có ảnh; `avatar_version` tăng mỗi lần đổi ảnh để cache theo `?v=`.
-- Chỉ thêm bảng mới; chạy lại nhiều lần vẫn an toàn. Bản api cũ không đọc bảng này; api mới đọc được cả khi chưa chạy migration (trả mặc định).
-- Không gán quyền cho ai: chỉ quản trị công ty (vai trò quản trị tenant) và super admin đổi được.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS core_schema.assistant_identity (
    id                   BOOLEAN PRIMARY KEY DEFAULT TRUE,
    name                 VARCHAR(30),
    avatar_key           TEXT,
    avatar_content_type  TEXT,
    avatar_size_bytes    INTEGER,
    avatar_version       INTEGER NOT NULL DEFAULT 0,
    updated_by           UUID,
    updated_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_assistant_identity_single_row CHECK (id),
    CONSTRAINT ck_assistant_identity_name CHECK (name IS NULL OR char_length(name) BETWEEN 1 AND 30),
    CONSTRAINT ck_assistant_identity_avatar CHECK ((avatar_key IS NULL) = (avatar_content_type IS NULL))
);
