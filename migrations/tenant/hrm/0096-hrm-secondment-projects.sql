-- 0096: Lệnh điều động (HRM) — "Dự án liên quan" chọn được NHIỀU dự án (thông tin lưu trữ, không ảnh hưởng quyền, người duyệt hay QLTT).
--  · `projects` là mảng JSON [{ "id": "<uuid dự án Workspace>", "label": "<mã - tên lúc chọn>" }], tối đa 20 dự án (server kiểm).
--  · Giữ nguyên `project_id` / `project_label` (luôn là dự án ĐẦU TIÊN của danh sách) để bản api cũ và code cũ vẫn đọc được.
--  · Lệnh cũ có một dự án được chép sang `projects` ngay trong migration.
-- Chỉ thêm cột; chạy lại nhiều lần vẫn an toàn.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE hrm_schema.secondment_orders
    ADD COLUMN IF NOT EXISTS projects JSONB NOT NULL DEFAULT '[]'::jsonb;

UPDATE hrm_schema.secondment_orders
   SET projects = jsonb_build_array(jsonb_build_object('id', project_id::text, 'label', COALESCE(project_label, '')))
 WHERE project_id IS NOT NULL
   AND projects = '[]'::jsonb;
