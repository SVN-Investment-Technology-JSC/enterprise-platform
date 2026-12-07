-- 0050: xoá mềm dự án đã huỷ.
--  1. `projects.deleted_at / deleted_by / delete_reason`: dự án đã xoá bị ẩn khỏi mọi truy vấn đọc của ứng dụng nhưng dòng
--     dữ liệu (và công việc, tài liệu, thành viên...) vẫn nằm nguyên trong DB; khôi phục = đặt `deleted_at` về NULL.
--     Mã dự án nằm trên chính dòng này (cột `code` UNIQUE) nên mã của dự án đã xoá không bao giờ được cấp lại.
--  2. `project_deletion_log`: nhật ký chỉ-thêm, ai xoá / khôi phục dự án nào, lúc nào, lý do. Lưu cả mã và tên tại thời điểm
--     đó để tra lại được dù dự án bị dọn về sau.
-- Chỉ thêm cột/bảng/chỉ mục (IF NOT EXISTS) nên chạy lại an toàn; bản app cũ bỏ qua các cột mới (rollback chỉ lùi image: dự
--     án đã xoá khi đó sẽ hiện lại ở bản cũ, dữ liệu không mất).
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE workspace_schema.projects
    ADD COLUMN IF NOT EXISTS deleted_at    TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS deleted_by    UUID,
    ADD COLUMN IF NOT EXISTS delete_reason TEXT;

-- Chỉ mục một phần: thùng rác và các phép loại trừ chỉ cần biết số ít dòng đã xoá.
CREATE INDEX IF NOT EXISTS idx_projects_deleted_at
    ON workspace_schema.projects (deleted_at DESC) WHERE deleted_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS workspace_schema.project_deletion_log (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id   UUID NOT NULL,
    project_code VARCHAR(100) NOT NULL,
    project_name VARCHAR(180) NOT NULL,
    action       VARCHAR(16) NOT NULL CHECK (action IN ('delete', 'restore')),
    reason       TEXT,
    actor_id     UUID NOT NULL,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_project_deletion_log_project
    ON workspace_schema.project_deletion_log (project_id, created_at DESC);
