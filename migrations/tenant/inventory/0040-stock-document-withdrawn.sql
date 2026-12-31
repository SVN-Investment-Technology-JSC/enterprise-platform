SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

-- Người lập thu hồi chứng từ đang Chờ duyệt về Nháp để sửa rồi gửi lại: nhật ký xử lý thêm loại sự kiện WITHDRAWN.
-- Chỉ nới danh sách giá trị cho phép của cột action; dòng cũ giữ nguyên, bản app cũ vẫn ghi được các loại cũ.
ALTER TABLE inventory_schema.stock_document_events DROP CONSTRAINT IF EXISTS stock_document_events_action_check;
ALTER TABLE inventory_schema.stock_document_events ADD CONSTRAINT stock_document_events_action_check CHECK (action IN
    ('CREATED', 'UPDATED', 'SUBMITTED', 'APPROVED', 'REJECTED', 'POSTED', 'CANCELLED', 'REVERSED', 'WITHDRAWN'));
