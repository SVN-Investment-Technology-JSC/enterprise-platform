-- 0009: nhật ký quản trị của Tài liệu chung (chỉ ghi thêm): ai chia sẻ thư mục cho ai, ai đổi độ mật tài liệu, tạo / đổi tên /
-- chuyển / xoá thư mục, đổi cấu hình kho ngoài và NAS, bật Trợ lý đọc thư mục. Bổ sung cho nhật ký truy cập tài liệu
-- (`document_access_logs`), `purge_log` và `nas_access_logs` đã có. Lưu người làm, loại thao tác, đối tượng, tóm tắt và chi
-- tiết trước/sau (jsonb nhỏ, không chứa mật khẩu hay khoá). Chỉ thêm bảng và chỉ mục (IF NOT EXISTS) nên chạy lại an toàn;
-- bản app cũ bỏ qua bảng này.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS shared_schema.admin_log (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    actor_id    UUID NOT NULL,
    action      VARCHAR(60) NOT NULL,
    entity_type VARCHAR(40) NOT NULL,
    entity_id   VARCHAR(120),
    summary     VARCHAR(500) NOT NULL,
    details     JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_shared_admin_log_created
    ON shared_schema.admin_log (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_shared_admin_log_entity
    ON shared_schema.admin_log (entity_type, entity_id, created_at DESC);
