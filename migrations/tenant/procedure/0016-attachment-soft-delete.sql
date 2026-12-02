SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- ===========================================================================
-- XOÁ MỀM TÀI LIỆU ĐÍNH KÈM CỦA HỒ SƠ
--
-- Người dùng xoá được tệp đã tải lên sai (ví dụ cùng một tệp tải hai lần).
-- Dòng đính kèm KHÔNG bị xoá: chỉ đóng dấu thời điểm, người xoá và lý do, để
-- còn truy vết. Mọi truy vấn liệt kê, tải, xem trước và đếm tệp bỏ qua dòng đã
-- đóng dấu. Đối tượng trong kho lưu trữ (S3 / MinIO / NAS) cũng được giữ lại:
-- nhiều tệp ở đây dùng CHUNG object_key với workspace_schema.document_versions
-- (tệp đã đưa sang tài liệu dự án), nên xoá đối tượng có thể làm hỏng tài liệu
-- bên Workspace. Việc dọn đối tượng mồ côi, nếu làm sau này, phải kiểm tra
-- object_key không còn được bảng nào khác tham chiếu.
--
-- Tương thích ngược: code đọc cột này qua to_jsonb nên bản app cũ và tenant
-- chưa chạy migration này vẫn đọc được (coi như chưa tệp nào bị xoá).
-- ===========================================================================
ALTER TABLE procedure_schema.attachments
    ADD COLUMN IF NOT EXISTS deleted_at timestamptz,
    ADD COLUMN IF NOT EXISTS deleted_by uuid,
    ADD COLUMN IF NOT EXISTS delete_reason text;

-- Hỗ trợ tác vụ dọn dẹp sau này: chỉ các dòng đã xoá mềm mới vào chỉ mục.
CREATE INDEX IF NOT EXISTS idx_procedure_attachments_deleted
    ON procedure_schema.attachments (deleted_at)
    WHERE deleted_at IS NOT NULL;

COMMENT ON COLUMN procedure_schema.attachments.deleted_at IS
    'Thời điểm xoá mềm; NULL là tệp còn hiệu lực. Đối tượng trong kho lưu trữ vẫn giữ (có thể dùng chung object_key với Workspace).';
COMMENT ON COLUMN procedure_schema.attachments.deleted_by IS
    'Người xoá tệp (user id).';
COMMENT ON COLUMN procedure_schema.attachments.delete_reason IS
    'Lý do xoá do người dùng nhập, tối đa 500 ký tự; có thể rỗng.';
