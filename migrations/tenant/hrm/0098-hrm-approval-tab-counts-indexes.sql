-- Số đơn ở các tab "Đơn từ cần xử lý" (GET /request-approval-counts) đếm theo trạng thái trong cả tenant: thêm chỉ mục
-- (tenant_id, status) cho các bảng đơn đã có màn duyệt để đếm gộp không quét toàn bảng.
-- Chạy lại được (IF NOT EXISTS); chỉ thêm chỉ mục nên bản app cũ không bị ảnh hưởng.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

CREATE INDEX IF NOT EXISTS idx_hrm_leave_requests_status ON hrm_schema.leave_requests (tenant_id, status);
CREATE INDEX IF NOT EXISTS idx_hrm_ot_requests_status ON hrm_schema.ot_requests (tenant_id, status);
CREATE INDEX IF NOT EXISTS idx_hrm_trip_requests_status ON hrm_schema.business_trip_requests (tenant_id, status);
CREATE INDEX IF NOT EXISTS idx_hrm_att_corrections_status ON hrm_schema.attendance_corrections (tenant_id, status);
CREATE INDEX IF NOT EXISTS idx_hrm_custom_requests_status ON hrm_schema.custom_requests (tenant_id, status);
