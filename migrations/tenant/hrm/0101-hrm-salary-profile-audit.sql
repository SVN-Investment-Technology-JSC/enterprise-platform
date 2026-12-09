-- Hồ sơ lương theo thời gian: ghi người tạo, cho huỷ lần thay đổi lương nhập sai (kèm người huỷ, thời điểm, lý do) và
-- đánh dấu hồ sơ sinh ra từ quyết định nhân sự. Chỉ thêm cột cho phép NULL, không đổi dữ liệu cũ: hồ sơ đã có để trống
-- các cột này; bản app cũ không đọc các cột mới nên vẫn chạy bình thường. Chạy lại được (IF NOT EXISTS).
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE hrm_schema.employee_salary_profiles ADD COLUMN IF NOT EXISTS created_by uuid;
ALTER TABLE hrm_schema.employee_salary_profiles ADD COLUMN IF NOT EXISTS cancelled_by uuid;
ALTER TABLE hrm_schema.employee_salary_profiles ADD COLUMN IF NOT EXISTS cancelled_at timestamptz;
ALTER TABLE hrm_schema.employee_salary_profiles ADD COLUMN IF NOT EXISTS cancel_reason text;
ALTER TABLE hrm_schema.employee_salary_profiles ADD COLUMN IF NOT EXISTS source_decision_id uuid;

-- Màn "Mức lương nhân viên" tra mức đang hiệu lực theo ngày của từng nhân viên.
CREATE INDEX IF NOT EXISTS idx_hrm_emp_salary_profiles_effective
  ON hrm_schema.employee_salary_profiles (tenant_id, employee_id, effective_from DESC)
  WHERE status <> 'CANCELLED';
