-- Tài liệu gắn vào Công việc khác (việc ngoài dự án, `standalone_tasks`): thêm 'standalone_task' vào loại thực thể của
-- document_links. Tài liệu loại này nằm ở kho cấp đơn vị (documents.project_id rỗng); tầng ứng dụng chỉ cho người xem
-- được việc đó (cùng luật với màn Công việc khác) cùng quản trị Workspace thấy và tải chúng.
--  · Dòng cũ không đổi. Bản app cũ không tạo loại mới; deploy bản app mới trước khi nhập tệp, vì bản cũ chưa lọc
--    tài liệu cấp đơn vị theo việc.
--  · Ràng buộc mang đúng tên Postgres tự đặt lúc tạo bảng (0002), bỏ rồi tạo lại nên chạy lại được.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE workspace_schema.document_links
    DROP CONSTRAINT IF EXISTS document_links_entity_type_check;

ALTER TABLE workspace_schema.document_links
    ADD CONSTRAINT document_links_entity_type_check
    CHECK (entity_type IN ('project', 'work_item', 'calendar_event', 'standalone_task'));
