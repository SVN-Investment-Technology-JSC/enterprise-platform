-- 0051: nhật ký hành động nhạy cảm của Workspace (chỉ ghi thêm): sửa tài chính dự án, đổi thành viên và chủ nhiệm, ghi/xoá khách hàng
-- và hợp đồng, đổi cài đặt dùng chung, xuất báo cáo. Lưu người làm, hành động, đối tượng và tóm tắt trước/sau (jsonb nhỏ).
-- Chỉ thêm bảng và chỉ mục (IF NOT EXISTS) nên chạy lại an toàn; bản app cũ bỏ qua bảng này.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS workspace_schema.workspace_audit_log (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    actor_id    UUID NOT NULL,
    action      VARCHAR(80) NOT NULL,
    entity_type VARCHAR(40) NOT NULL,
    entity_id   VARCHAR(120),
    summary     JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_workspace_audit_log_created
    ON workspace_schema.workspace_audit_log (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_workspace_audit_log_entity
    ON workspace_schema.workspace_audit_log (entity_type, entity_id, created_at DESC);
