-- Đơn vắng mặt nhiều khoảng: các khoảng của một lần gửi dùng chung `group_id` (bằng id của khoảng chính). Khoảng chính nối quy
-- trình duyệt; duyệt, từ chối hoặc rút khoảng chính thì cả nhóm đổi trạng thái cùng lúc. Mỗi khoảng vẫn là một dòng đơn riêng
-- nên bảng công và tính lương đọc như cũ. Chỉ thêm cột và chỉ mục (cùng khuôn với 0084 của đơn làm thêm giờ).
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE hrm_schema.absence_requests ADD COLUMN IF NOT EXISTS group_id uuid;
CREATE INDEX IF NOT EXISTS idx_hrm_absence_requests_group
  ON hrm_schema.absence_requests (tenant_id, group_id) WHERE group_id IS NOT NULL;
