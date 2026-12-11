SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

-- ĐƠN VẮNG MẶT: người lao động vắng mặt một khoảng giờ TRONG ca làm việc của một ngày. Mỗi đơn một đoạn (nhiều đoạn trong ngày
-- = nhiều đơn). Lý do chọn từ danh mục request_reasons (kind = ABSENCE) có hai cờ: `paid` (có lương) và `counts_as_work`
-- (tính công). Tính công kéo theo có lương. Ba nhóm: tính công (đi việc công ty), không tính công + có lương, không tính công +
-- không lương. Đơn lưu bản chụp hai cờ lúc tạo (paid, counts_as_work) nên sửa danh mục sau này không đổi đơn cũ.
-- Đơn đã duyệt ảnh hưởng tính công (bảng công, đi trễ / về sớm, phút làm việc, phút trả lương); tính lại khi duyệt / huỷ / đảo.

ALTER TABLE hrm_schema.request_reasons
  ADD COLUMN IF NOT EXISTS counts_as_work boolean NOT NULL DEFAULT false;
ALTER TABLE hrm_schema.request_reasons DROP CONSTRAINT IF EXISTS request_reasons_counts_as_work_chk;
ALTER TABLE hrm_schema.request_reasons ADD CONSTRAINT request_reasons_counts_as_work_chk
  CHECK (NOT counts_as_work OR paid) NOT VALID;
ALTER TABLE hrm_schema.request_reasons VALIDATE CONSTRAINT request_reasons_counts_as_work_chk;
COMMENT ON COLUMN hrm_schema.request_reasons.counts_as_work IS
  'Tính công (true): khoảng thời gian của đơn vẫn được tính là đã làm việc (ví dụ đi việc công ty); chỉ dùng cho đơn vắng mặt, luôn kéo theo paid = true';

ALTER TABLE hrm_schema.request_reason_categories DROP CONSTRAINT IF EXISTS request_reason_categories_engine_check;
ALTER TABLE hrm_schema.request_reason_categories ADD CONSTRAINT request_reason_categories_engine_check
  CHECK (engine IN ('LEAVE','OVERTIME','BUSINESS_TRIP','SHIFT_CHANGE','ATTENDANCE_CORRECTION','ADVANCE','PROFILE_CORRECTION','ABSENCE','GENERIC'));

CREATE TABLE IF NOT EXISTS hrm_schema.absence_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  work_date date NOT NULL,
  from_at timestamptz NOT NULL,
  to_at timestamptz NOT NULL,
  duration_minutes integer NOT NULL CHECK (duration_minutes > 0),
  reason_id uuid,
  reason_name varchar(255),
  reason text NOT NULL DEFAULT '',
  paid boolean NOT NULL DEFAULT false,
  counts_as_work boolean NOT NULL DEFAULT false,
  status varchar(30) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED','CANCELLED')),
  submitted_by uuid,
  approved_by uuid,
  approved_at timestamptz,
  rejection_reason text,
  applied_at timestamptz,
  timesheet_updated_at timestamptz,
  workflow_instance_id uuid,
  procedure_instance_id uuid,
  current_step_name varchar(100),
  current_assignee_id varchar(100),
  current_assignee_name text,
  workflow_status varchar(50) DEFAULT 'DRAFT',
  created_on_behalf boolean NOT NULL DEFAULT false,
  on_behalf_reason text,
  on_behalf_by_name text,
  revision integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT absence_requests_time_range_check CHECK (to_at > from_at),
  CONSTRAINT absence_requests_counts_paid_check CHECK (NOT counts_as_work OR paid)
);
CREATE INDEX IF NOT EXISTS idx_hrm_absence_requests_emp ON hrm_schema.absence_requests (tenant_id, employee_id, status);
CREATE INDEX IF NOT EXISTS idx_hrm_absence_requests_status ON hrm_schema.absence_requests (tenant_id, status);
CREATE INDEX IF NOT EXISTS idx_hrm_absence_requests_work_date ON hrm_schema.absence_requests (tenant_id, work_date);
CREATE INDEX IF NOT EXISTS absence_requests_current_step_idx
  ON hrm_schema.absence_requests (tenant_id, current_step_name) WHERE current_step_name IS NOT NULL;
COMMENT ON TABLE hrm_schema.absence_requests IS 'Đơn vắng mặt một khoảng giờ trong ca; một đơn một đoạn [from_at, to_at) trong ngày work_date';
COMMENT ON COLUMN hrm_schema.absence_requests.reason IS 'Mô tả (văn bản tự do). Lý do chọn từ danh mục ở reason_id/reason_name';
COMMENT ON COLUMN hrm_schema.absence_requests.paid IS 'Bản chụp lý do lúc tạo đơn: có lương';
COMMENT ON COLUMN hrm_schema.absence_requests.counts_as_work IS 'Bản chụp lý do lúc tạo đơn: tính công (kéo theo có lương)';

-- Sự kiện đơn và chặn chuyển trạng thái khi đang chạy quy trình, như các bảng đơn khác.
CREATE OR REPLACE FUNCTION hrm_schema.canonical_request_kind(kind text) RETURNS text AS $$
  SELECT CASE kind WHEN 'LEAVE' THEN 'leave' WHEN 'OT' THEN 'ot' WHEN 'BUSINESS_TRIP' THEN 'business_trip'
    WHEN 'SHIFT_CHANGE' THEN 'shift_change' WHEN 'ATTENDANCE' THEN 'correction' WHEN 'ADVANCE' THEN 'advance'
    WHEN 'PROFILE' THEN 'profile_correction' WHEN 'CUSTOM' THEN 'custom' WHEN 'ABSENCE' THEN 'absence' ELSE kind END;
$$ LANGUAGE sql IMMUTABLE;

DROP TRIGGER IF EXISTS hrm_workflow_guard ON hrm_schema.absence_requests;
CREATE TRIGGER hrm_workflow_guard BEFORE UPDATE OF status ON hrm_schema.absence_requests
  FOR EACH ROW EXECUTE FUNCTION hrm_schema.guard_workflow_transition('absence');
DROP TRIGGER IF EXISTS hrm_request_event ON hrm_schema.absence_requests;
CREATE TRIGGER hrm_request_event AFTER INSERT OR UPDATE OF status ON hrm_schema.absence_requests
  FOR EACH ROW EXECUTE FUNCTION hrm_schema.record_request_event('ABSENCE');

-- Danh sách loại đơn hợp lệ ở các bảng cấu hình / liên kết.
ALTER TABLE hrm_schema.procedure_links DROP CONSTRAINT IF EXISTS procedure_links_request_kind_check;
ALTER TABLE hrm_schema.procedure_links ADD CONSTRAINT procedure_links_request_kind_check
  CHECK (request_kind IN ('leave','ot','business_trip','shift_change','correction','advance','profile_correction','custom','absence'));
ALTER TABLE hrm_schema.request_drafts DROP CONSTRAINT IF EXISTS request_drafts_request_kind_check;
ALTER TABLE hrm_schema.request_drafts ADD CONSTRAINT request_drafts_request_kind_check
  CHECK (request_kind IN ('leave','ot','business_trip','shift_change','correction','advance','profile_correction','custom','absence'));
ALTER TABLE hrm_schema.request_time_rules DROP CONSTRAINT IF EXISTS request_time_rules_kind;
ALTER TABLE hrm_schema.request_time_rules ADD CONSTRAINT request_time_rules_kind
  CHECK (request_kind IN ('leave','ot','business_trip','shift_change','correction','advance','profile_correction','custom','absence'));
ALTER TABLE hrm_schema.request_reversals DROP CONSTRAINT IF EXISTS request_reversals_request_kind_check;
ALTER TABLE hrm_schema.request_reversals ADD CONSTRAINT request_reversals_request_kind_check
  CHECK (request_kind IN ('leave','ot','business_trip','correction','advance','absence'));
ALTER TABLE hrm_schema.request_proxy_rules DROP CONSTRAINT IF EXISTS request_proxy_rules_kinds;
ALTER TABLE hrm_schema.request_proxy_rules ADD CONSTRAINT request_proxy_rules_kinds
  CHECK (cardinality(request_kinds) > 0 AND request_kinds <@ ARRAY['leave','ot','business_trip','correction','absence']::text[]);

-- Cách duyệt mặc định (DIRECT) cho tenant HRM đã có; tenant mới được seed ở bước cấp module (HRM_REQUEST_KINDS).
INSERT INTO hrm_schema.request_procedure_bindings(tenant_id, request_kind, mode)
SELECT t.tenant_id, 'absence', 'DIRECT'
FROM (
  SELECT tenant_id FROM hrm_schema.employee_profiles
  UNION SELECT tenant_id FROM hrm_schema.request_procedure_bindings
  UNION SELECT tenant_id FROM hrm_schema.timesheet_periods
  UNION SELECT tenant_id FROM hrm_schema.leave_types
) t
WHERE NOT EXISTS (
  SELECT 1 FROM hrm_schema.request_procedure_bindings b
  WHERE b.tenant_id = t.tenant_id AND b.request_kind = 'absence' AND b.sub_type_code IS NULL AND b.is_active
);

-- Loại đơn hệ thống "Vắng mặt" cho tenant đã có (cùng nội dung với SYSTEM_REQUEST_TYPES trong hrm-request-types.ts, có test đối chiếu).
INSERT INTO hrm_schema.request_reason_categories
  (tenant_id, code, name, description, engine, time_mode, is_system, sort_order)
SELECT t.tenant_id, d.code, d.name, d.description, d.engine, d.time_mode, true, d.sort_order
FROM (
  SELECT tenant_id FROM hrm_schema.employee_profiles
  UNION SELECT tenant_id FROM hrm_schema.request_procedure_bindings
  UNION SELECT tenant_id FROM hrm_schema.leave_types
  UNION SELECT tenant_id FROM hrm_schema.request_reason_categories
) t
CROSS JOIN (VALUES
  ('ABSENCE', 'Vắng mặt', 'Vắng mặt một khoảng giờ trong ca: có phép theo lý do, tính công hoặc không, có lương hoặc không.', 'ABSENCE', 'RANGE_DATETIME', 35)
) AS d(code, name, description, engine, time_mode, sort_order)
WHERE NOT EXISTS (
  SELECT 1 FROM hrm_schema.request_reason_categories c
   WHERE c.tenant_id = t.tenant_id AND upper(c.code) = d.code
);

-- Lý do mặc định của đơn vắng mặt (có thể sửa trong Loại đơn và lý do). Chỉ tạo cho tenant chưa từng có lý do kind ABSENCE.
INSERT INTO hrm_schema.request_reasons (tenant_id, kind, code, name, description, paid, counts_as_work, requires_description, sort_order)
SELECT c.tenant_id, 'ABSENCE', d.code, d.name, d.description, d.paid, d.counts_as_work, d.requires_description, d.sort_order
FROM hrm_schema.request_reason_categories c
CROSS JOIN (VALUES
  ('ABS_COMPANY',  'Đi việc công ty',    'Vắng mặt để đi làm việc cho công ty, vẫn tính công và có lương',      true,  true,  false, 10),
  ('ABS_FAMILY',   'Bận việc gia đình',  'Vắng mặt có phép vì việc gia đình, không tính công, không lương',     false, false, false, 20),
  ('ABS_PERSONAL', 'Việc cá nhân',       'Ra ngoài giải quyết việc cá nhân, không tính công, không lương',      false, false, false, 30),
  ('ABS_MEDICAL',  'Khám bệnh',          'Vắng mặt đi khám bệnh, không tính công, vẫn hưởng lương',             true,  false, false, 40),
  ('ABS_OTHER',    'Khác',               'Lý do khác, cần mô tả cụ thể',                                        false, false, true,  90)
) AS d(code, name, description, paid, counts_as_work, requires_description, sort_order)
WHERE upper(c.code) = 'ABSENCE' AND c.deleted_at IS NULL AND c.engine = 'ABSENCE'
  AND NOT EXISTS (
    SELECT 1 FROM hrm_schema.request_reasons r WHERE r.tenant_id = c.tenant_id AND r.kind = 'ABSENCE'
  )
ON CONFLICT DO NOTHING;
