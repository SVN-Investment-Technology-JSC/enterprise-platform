-- 0011: nhật ký thay đổi cấu hình Văn thư và xuất sổ (chỉ ghi thêm): danh sách người làm văn thư, ủy quyền duyệt, độ mật
-- (cờ mật), cài đặt chung, quy trình, sổ đăng ký, danh mục; mỗi lần xuất sổ theo dõi ra Excel. Lưu người làm, loại, tóm tắt
-- và chi tiết trước/sau (jsonb nhỏ). Chỉ thêm bảng và chỉ mục (IF NOT EXISTS) nên chạy lại an toàn; bản app cũ bỏ qua bảng này.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS correspondence_schema.config_audit (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id    UUID NOT NULL,
    kind       VARCHAR(60) NOT NULL,
    summary    VARCHAR(500) NOT NULL,
    details    JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_correspondence_config_audit_created
    ON correspondence_schema.config_audit (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_correspondence_config_audit_kind
    ON correspondence_schema.config_audit (kind, created_at DESC);
