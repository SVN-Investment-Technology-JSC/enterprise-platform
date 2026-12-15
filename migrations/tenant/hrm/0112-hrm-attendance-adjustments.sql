-- Điều chỉnh chấm công của HR / quản trị (quyền hrm.attendance.adjust) KHÔNG phải đơn giải trình công:
--   * Trước đây mỗi lần HR huỷ lượt chấm / thêm giờ chấm được ghi thành một dòng attendance_corrections (APPROVED,
--     reason_name 'Điều chỉnh của HR', người gửi = người duyệt). Dòng đó bị tính vào hạn mức đơn giải trình của tháng,
--     hiện trong danh sách đơn từ, báo cáo đơn từ, bảng công, và trigger hrm_request_event còn phát sự kiện "đơn mới".
--   * Từ nay điều chỉnh lưu ở bảng riêng hrm_schema.attendance_adjustments: không trigger đơn từ, không quy trình duyệt,
--     không thông báo. attendance_events.voided_by_correction_id (không có khoá ngoại) vẫn là dấu "lượt đã huỷ" và giữ
--     nguyên id: id điều chỉnh cũ được giữ khi chuyển bảng nên mọi lượt đã huỷ / lượt HR thêm (evidence.correctionId)
--     vẫn trỏ đúng bản ghi, không phải sửa attendance_events.
--   * Dòng cũ được chuyển sang bảng mới kèm bản sao nguyên dòng (legacy_correction) và dữ liệu phụ (legacy_dependents) rồi mới
--     xoá khỏi attendance_corrections; audit_log (ATTENDANCE_HR_ADJUSTED) và attendance_events giữ nguyên. Đơn nhân viên tự tạo
--     không bị đụng. Chạy lại được (chỉ chuyển dòng chưa chuyển).
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

CREATE TABLE IF NOT EXISTS hrm_schema.attendance_adjustments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  work_date date NOT NULL,
  attendance_id uuid,
  -- Giờ vào/ra của ngày ngay trước khi điều chỉnh (để đối chiếu).
  old_check_in_at timestamptz,
  old_check_out_at timestamptz,
  -- Giờ chấm HR thêm: [{kind:'IN'|'OUT', at}]; lượt tạo ra có source MANUAL_CORRECTION, evidence {correctionId: id, adjustedByHr: true}.
  added_punches jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- Lượt chấm bị huỷ (attendance_events.voided_by_correction_id = id).
  voided_event_ids uuid[] NOT NULL DEFAULT '{}',
  reason text NOT NULL,
  adjusted_by uuid NOT NULL,
  adjusted_at timestamptz NOT NULL DEFAULT now(),
  -- Dòng attendance_corrections gốc (đủ mọi cột) của điều chỉnh ghi trước bản này; NULL với điều chỉnh mới.
  legacy_correction jsonb,
  -- Dữ liệu phụ của dòng cũ (bình luận, liên kết dự án, phiếu duyệt trực tiếp, thông báo cũ) được gỡ khỏi bảng đơn từ.
  legacy_dependents jsonb,
  FOREIGN KEY (tenant_id, employee_id) REFERENCES core_schema.employees(tenant_id, id)
);
CREATE INDEX IF NOT EXISTS idx_hrm_att_adjustments_emp_date
  ON hrm_schema.attendance_adjustments (tenant_id, employee_id, work_date);

-- Nhận diện CHẶT dòng do adjustAttendanceByHr sinh ra (đơn nhân viên tự tạo không thoả):
--   1. reason_name = 'Điều chỉnh của HR' và reason_id IS NULL (nhãn do hệ thống ghi; đơn nộp qua luồng đơn từ luôn có lý do từ danh mục),
--   2. status = 'APPROVED', approved_by = submitted_by (HR tự ghi và tự duyệt ngay lúc tạo),
--   3. không qua luồng đơn: procedure_instance_id IS NULL, revision = 1, không tạo hộ, không có liên kết quy trình
--      (procedure_links, workflow_links), bản nháp đã nộp, đơn thay thế, huỷ duyệt / sửa sau duyệt,
--   4. có dấu vết của điều chỉnh: lượt chấm do HR thêm (evidence.adjustedByHr = true, correctionId = id), hoặc lượt chấm bị huỷ
--      trỏ về (voided_by_correction_id = id), hoặc audit ATTENDANCE_HR_ADJUSTED có entity_id = id.
CREATE TEMP TABLE hrm_0112_move (id uuid PRIMARY KEY, tenant_id uuid NOT NULL) ON COMMIT DROP;

WITH audited AS (
  SELECT DISTINCT entity_id FROM hrm_schema.audit_log WHERE action = 'ATTENDANCE_HR_ADJUSTED' AND entity_id IS NOT NULL
), candidate AS (
  SELECT c.* FROM hrm_schema.attendance_corrections c
   WHERE c.reason_name = 'Điều chỉnh của HR' AND c.reason_id IS NULL
     AND c.status = 'APPROVED' AND c.approved_by IS NOT NULL AND c.submitted_by = c.approved_by
     AND c.procedure_instance_id IS NULL AND COALESCE(c.revision, 1) = 1 AND NOT c.created_on_behalf
)
INSERT INTO hrm_0112_move (id, tenant_id)
SELECT c.id, c.tenant_id FROM candidate c
 WHERE (
         EXISTS (SELECT 1 FROM hrm_schema.attendance_events e
                  WHERE e.tenant_id = c.tenant_id AND e.employee_id = c.employee_id AND e.work_date = c.request_date
                    AND ((e.evidence->>'adjustedByHr' = 'true' AND e.evidence->>'correctionId' = c.id::text)
                         OR e.voided_by_correction_id = c.id))
         OR EXISTS (SELECT 1 FROM audited a WHERE a.entity_id = c.id)
       )
   AND EXISTS (SELECT 1 FROM core_schema.employees emp WHERE emp.tenant_id = c.tenant_id AND emp.id = c.employee_id)
   AND NOT EXISTS (SELECT 1 FROM hrm_schema.procedure_links l WHERE l.tenant_id = c.tenant_id AND l.request_kind = 'correction' AND l.request_id = c.id)
   AND NOT EXISTS (SELECT 1 FROM hrm_schema.workflow_links l WHERE l.tenant_id = c.tenant_id AND l.request_id = c.id)
   AND NOT EXISTS (SELECT 1 FROM hrm_schema.request_drafts d WHERE d.tenant_id = c.tenant_id AND d.submitted_request_id = c.id)
   AND NOT EXISTS (SELECT 1 FROM hrm_schema.request_replacements r
                    WHERE r.tenant_id = c.tenant_id AND (r.old_request_id = c.id OR r.new_request_id = c.id))
   AND NOT EXISTS (SELECT 1 FROM hrm_schema.request_reversals r WHERE r.tenant_id = c.tenant_id AND r.request_id = c.id)
   AND NOT EXISTS (SELECT 1 FROM hrm_schema.request_post_approval_edits r WHERE r.tenant_id = c.tenant_id AND r.request_id = c.id)
ON CONFLICT (id) DO NOTHING;

INSERT INTO hrm_schema.attendance_adjustments
  (id, tenant_id, employee_id, work_date, attendance_id, old_check_in_at, old_check_out_at, added_punches, voided_event_ids,
   reason, adjusted_by, adjusted_at, legacy_correction, legacy_dependents)
SELECT c.id, c.tenant_id, c.employee_id, c.request_date, c.attendance_id, c.old_check_in_at, c.old_check_out_at,
       COALESCE(c.corrected_sessions, '[]'::jsonb),
       ARRAY(
         SELECT e.id FROM hrm_schema.attendance_events e
          WHERE e.tenant_id = c.tenant_id AND e.employee_id = c.employee_id AND e.work_date = c.request_date
            AND e.voided_by_correction_id = c.id AND COALESCE(e.evidence->>'correctionId', '') <> c.id::text
          ORDER BY e.occurred_at, e.id),
       c.reason, c.approved_by, COALESCE(c.approved_at, c.created_at), to_jsonb(c),
       jsonb_strip_nulls(jsonb_build_object(
         'requestComments', (SELECT jsonb_agg(to_jsonb(x)) FROM hrm_schema.request_comments x
                              WHERE x.tenant_id = c.tenant_id AND x.request_id = c.id),
         'requestProjectLinks', (SELECT jsonb_agg(to_jsonb(x)) FROM hrm_schema.request_project_links x
                                  WHERE x.tenant_id = c.tenant_id AND x.request_id = c.id),
         'directApprovalDecisions', (SELECT jsonb_agg(to_jsonb(x)) FROM hrm_schema.direct_approval_decisions x
                                      WHERE x.tenant_id = c.tenant_id AND x.request_id = c.id),
         'notifications', (SELECT jsonb_agg(to_jsonb(x)) FROM hrm_schema.notifications x
                            WHERE x.tenant_id = c.tenant_id AND x.request_id = c.id)))
  FROM hrm_schema.attendance_corrections c
  JOIN hrm_0112_move m ON m.id = c.id AND m.tenant_id = c.tenant_id
ON CONFLICT (id) DO NOTHING;

-- Dữ liệu phụ đã sao vào legacy_dependents: gỡ để không còn mồ côi trỏ tới đơn không tồn tại.
DELETE FROM hrm_schema.request_comments x USING hrm_0112_move m WHERE x.tenant_id = m.tenant_id AND x.request_id = m.id;
DELETE FROM hrm_schema.request_project_links x USING hrm_0112_move m WHERE x.tenant_id = m.tenant_id AND x.request_id = m.id;
DELETE FROM hrm_schema.direct_approval_decisions x USING hrm_0112_move m WHERE x.tenant_id = m.tenant_id AND x.request_id = m.id;
DELETE FROM hrm_schema.notifications x USING hrm_0112_move m WHERE x.tenant_id = m.tenant_id AND x.request_id = m.id;

-- Trung tâm thông báo (notification_schema) không có gì để gỡ: dòng điều chỉnh chỉ phát sự kiện hrm.request.created (không có
-- mẫu thông báo nào) và tiêu chí trên loại mọi dòng đã đổi trạng thái (đổi trạng thái mới sinh thông báo cho người gửi).
DELETE FROM hrm_schema.attendance_corrections c
 USING hrm_0112_move m, hrm_schema.attendance_adjustments a
 WHERE c.id = m.id AND c.tenant_id = m.tenant_id AND a.id = c.id AND a.tenant_id = c.tenant_id;
