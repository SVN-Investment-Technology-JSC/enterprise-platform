SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

-- 1) Quyết định "Điều chỉnh lương" (SALARY_ADJUST): chỉ đổi mức lương, không đổi chức danh.
ALTER TABLE hrm_schema.personnel_decisions
  DROP CONSTRAINT IF EXISTS personnel_decisions_decision_type_check;
ALTER TABLE hrm_schema.personnel_decisions
  ADD CONSTRAINT personnel_decisions_decision_type_check
  CHECK (decision_type IN ('APPOINT','PROMOTE','TRANSFER','CONCURRENT','DISMISS','CHANGE_MANAGER','REVOKE','SALARY_ADJUST'));
ALTER TABLE hrm_schema.personnel_decisions
  DROP CONSTRAINT IF EXISTS ck_hrm_personnel_decision_target;
ALTER TABLE hrm_schema.personnel_decisions
  ADD CONSTRAINT ck_hrm_personnel_decision_target
  CHECK (decision_type IN ('DISMISS','CHANGE_MANAGER','SALARY_ADJUST') OR to_position_node_id IS NOT NULL);

-- 2) Dòng lương do quyết định tạo trước đây chưa ghi quyết định nguồn: nối lại theo số quyết định trong lý do.
UPDATE hrm_schema.employee_salary_profiles s
   SET source_decision_id = d.id
  FROM hrm_schema.personnel_decisions d
 WHERE s.source_decision_id IS NULL
   AND d.tenant_id = s.tenant_id
   AND d.employee_id = s.employee_id
   AND d.salary_changed
   AND d.status = 'APPLIED'
   AND s.effective_from = COALESCE(d.salary_effective_date, d.effective_date)
   AND s.change_reason LIKE 'Theo ' || d.decision_no || '%';

-- 3) Bỏ hẳn ngạch / bậc lương.
DROP VIEW IF EXISTS hrm_schema.employee_directory;
CREATE VIEW hrm_schema.employee_directory AS
SELECT ep.employee_id,
       ep.tenant_id,
       ep.employee_code,
       ep.personal_email,
       ep.phone,
       ep.date_of_birth,
       ep.gender,
       ep.identity_card_number,
       ep.identity_card_issued_date,
       ep.identity_card_issued_place,
       ep.tax_code,
       ep.social_insurance_number,
       ep.bank_account_number,
       ep.bank_name,
       ep.bank_branch,
       ep.current_address,
       ep.permanent_address,
       ep.emergency_contact_name,
       ep.emergency_contact_phone,
       ep.emergency_contact_relationship,
       ep.join_date,
       ep.official_date,
       ep.employment_status,
       ep.note,
       ep.created_at,
       ep.updated_at,
       ep.created_by,
       ep.updated_by,
       ep.deleted_at,
       ep.deleted_by,
       e.user_id,
       e.full_name,
       e.work_email,
       org.position_id,
       org.position_code,
       org.position_name,
       org.department_id,
       org.department_code,
       org.department_name,
       org.division_name,
       ep.marital_status,
       ep.nationality,
       ep.ethnicity,
       ep.religion,
       ep.place_of_birth,
       ep.hometown,
       ep.identity_card_expiry_date
FROM hrm_schema.employee_profiles ep
JOIN core_schema.employees e ON e.id = ep.employee_id AND e.tenant_id = ep.tenant_id
LEFT JOIN LATERAL (
  SELECT pos.id AS position_id,
         pos.code AS position_code,
         pos.name AS position_name,
         unit.id AS department_id,
         unit.code AS department_code,
         unit.name AS department_name,
         division.name AS division_name
  FROM core_schema.organization_node_assignments a
  JOIN core_schema.organization_nodes pos ON pos.id = a.node_id AND pos.category::text = 'position'::text AND pos.deleted_at IS NULL
  LEFT JOIN core_schema.organization_nodes unit ON unit.id = pos.parent_id AND unit.deleted_at IS NULL
  LEFT JOIN core_schema.organization_nodes division ON division.id = unit.parent_id AND division.deleted_at IS NULL
  WHERE (a.employee_id = e.id OR (e.user_id IS NOT NULL AND a.user_id = e.user_id))
    AND a.deleted_at IS NULL
    AND (
      (a.status::text = 'active'::text AND (a.start_date IS NULL OR a.start_date <= CURRENT_DATE) AND (a.end_date IS NULL OR a.end_date >= CURRENT_DATE))
      OR
      ep.employment_status NOT IN ('OFFICIAL', 'PROBATION')
    )
  ORDER BY
    (a.status::text = 'active'::text AND (a.start_date IS NULL OR a.start_date <= CURRENT_DATE) AND (a.end_date IS NULL OR a.end_date >= CURRENT_DATE)) DESC,
    a.is_primary DESC,
    COALESCE(a.end_date, a.start_date, a.created_at) DESC,
    a.id
  LIMIT 1
) org ON true
WHERE e.deleted_at IS NULL;

ALTER TABLE hrm_schema.employee_salary_profiles DROP COLUMN IF EXISTS salary_step_id;
ALTER TABLE hrm_schema.employee_salary_profiles DROP COLUMN IF EXISTS salary_grade_id;
ALTER TABLE hrm_schema.personnel_decisions
  DROP COLUMN IF EXISTS from_salary_step_id,
  DROP COLUMN IF EXISTS from_salary_grade_id,
  DROP COLUMN IF EXISTS to_salary_step_id,
  DROP COLUMN IF EXISTS to_salary_grade_id;
ALTER TABLE hrm_schema.position_profiles DROP COLUMN IF EXISTS salary_grade_id;
DROP TABLE IF EXISTS hrm_schema.salary_grade_steps;
DROP TABLE IF EXISTS hrm_schema.salary_grades;
