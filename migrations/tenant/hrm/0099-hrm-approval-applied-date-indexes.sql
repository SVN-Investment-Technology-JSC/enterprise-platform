-- Màn "Đơn từ cần xử lý" lọc đơn theo NGÀY ÁP DỤNG (appliedFrom/appliedTo) ở máy chủ để chỉ nạp tháng đang xem: thêm chỉ mục theo
-- ngày áp dụng cho các bảng đơn có màn duyệt. Chỉ thêm chỉ mục (IF NOT EXISTS, chạy lại được); bản app cũ không bị ảnh hưởng.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

CREATE INDEX IF NOT EXISTS idx_hrm_leave_requests_from_date ON hrm_schema.leave_requests (tenant_id, from_date);
CREATE INDEX IF NOT EXISTS idx_hrm_leave_requests_to_date ON hrm_schema.leave_requests (tenant_id, to_date);
CREATE INDEX IF NOT EXISTS idx_hrm_ot_requests_work_date ON hrm_schema.ot_requests (tenant_id, work_date);
CREATE INDEX IF NOT EXISTS idx_hrm_trip_requests_from_date ON hrm_schema.business_trip_requests (tenant_id, from_date);
CREATE INDEX IF NOT EXISTS idx_hrm_trip_requests_to_date ON hrm_schema.business_trip_requests (tenant_id, to_date);
CREATE INDEX IF NOT EXISTS idx_hrm_att_corrections_request_date ON hrm_schema.attendance_corrections (tenant_id, request_date);
CREATE INDEX IF NOT EXISTS idx_hrm_custom_requests_created ON hrm_schema.custom_requests (tenant_id, created_at);
