SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

-- LÀM VIỆC TỪ XA (ký hiệu ON trên bảng công). Loại đơn tuỳ chỉnh (engine GENERIC, 0047) được đánh dấu `is_remote`: đơn đã
-- duyệt của loại này làm ngày làm việc theo lịch hiện ký hiệu ON ở màn Bảng công và báo cáo bảng chấm công. Loại GENERIC khác
-- vẫn chỉ ghi nhận và duyệt, không ảnh hưởng bảng công. Chỉ loại GENERIC có cờ này, và loại có cờ phải có thời gian (RANGE_DATETIME
-- từ ... đến ... như đơn nghỉ phép, DATE_RANGE hoặc SINGLE_DATE), không được là NONE; ngày nào đơn chạm tới đều tính là ngày có đơn
-- từ xa (đơn nửa ngày vẫn đánh dấu ngày đó, ON chỉ ghi khi ngày chưa có công thực tế).
ALTER TABLE hrm_schema.request_reason_categories
  ADD COLUMN IF NOT EXISTS is_remote boolean NOT NULL DEFAULT false;
ALTER TABLE hrm_schema.request_reason_categories DROP CONSTRAINT IF EXISTS request_reason_categories_remote_check;
ALTER TABLE hrm_schema.request_reason_categories ADD CONSTRAINT request_reason_categories_remote_check
  CHECK (NOT is_remote OR (engine = 'GENERIC' AND time_mode IN ('RANGE_DATETIME', 'DATE_RANGE', 'SINGLE_DATE')));
COMMENT ON COLUMN hrm_schema.request_reason_categories.is_remote IS 'true: đơn đã duyệt của loại GENERIC này là làm việc từ xa, bảng công hiện ký hiệu ON (không tính vào ngày công)';

-- Loại mặc định "Làm việc từ xa" (mã REMOTE) cho tenant HRM đã có; quản trị sửa tên, trường, lý do, bật/tắt được như mọi loại
-- tự tạo (người duyệt cấu hình ở Cấu hình > đường duyệt, theo mã loại REMOTE). Tenant mới: ensureSystemRequestTypes tạo khi
-- đọc lần đầu. Bỏ qua tenant đã có loại mã REMOTE (kể cả đã xoá mềm, để loại đã xoá không sống lại) hoặc đã tự tạo loại cùng tên.
INSERT INTO hrm_schema.request_reason_categories
  (tenant_id, code, name, description, engine, time_mode, requires_attachment, fields, is_system, active, sort_order, is_remote)
SELECT t.tenant_id, 'REMOTE', 'Làm việc từ xa',
       NULL,
       'GENERIC', 'RANGE_DATETIME', false,
       '[{"key":"work_location","label":"Địa điểm làm việc","type":"text","required":true}]'::jsonb,
       false, true, 80, true
FROM (
  SELECT tenant_id FROM hrm_schema.employee_profiles
  UNION SELECT tenant_id FROM hrm_schema.request_procedure_bindings
  UNION SELECT tenant_id FROM hrm_schema.leave_types
  UNION SELECT tenant_id FROM hrm_schema.request_reason_categories
) t
WHERE NOT EXISTS (
  SELECT 1 FROM hrm_schema.request_reason_categories c
   WHERE c.tenant_id = t.tenant_id
     AND (upper(c.code) = 'REMOTE' OR (c.deleted_at IS NULL AND lower(c.name) = lower('Làm việc từ xa')))
);

-- Lý do mặc định của loại REMOTE (request_reasons.kind = mã loại). Chỉ tạo cho tenant chưa từng có lý do kind REMOTE.
INSERT INTO hrm_schema.request_reasons (tenant_id, kind, code, name, description, paid, requires_description, sort_order)
SELECT c.tenant_id, 'REMOTE', d.code, d.name, d.description, true, d.requires_description, d.sort_order
FROM hrm_schema.request_reason_categories c
CROSS JOIN (VALUES
  ('REMOTE_FOCUS',    'Công việc cần tập trung',   'Làm việc từ xa để xử lý công việc cần tập trung',  false, 10),
  ('REMOTE_CUSTOMER', 'Hỗ trợ khách hàng từ xa',   'Hỗ trợ, làm việc với khách hàng từ xa',            false, 20),
  ('REMOTE_PERSONAL', 'Lý do cá nhân',             'Làm việc từ xa vì lý do cá nhân',                  false, 30),
  ('REMOTE_OTHER',    'Khác',                      'Lý do khác, cần mô tả cụ thể',                     true,  90)
) AS d(code, name, description, requires_description, sort_order)
WHERE upper(c.code) = 'REMOTE' AND c.deleted_at IS NULL AND c.is_remote
  AND NOT EXISTS (
    SELECT 1 FROM hrm_schema.request_reasons r WHERE r.tenant_id = c.tenant_id AND r.kind = 'REMOTE'
  )
ON CONFLICT DO NOTHING;
