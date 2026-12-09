-- Quyết định nhân sự tách các mốc ngày (yêu cầu 5.1): ngày ban hành/ký (issue_date), hiệu lực đến (effective_to, tuỳ
-- chọn) và ngày áp dụng lương mới (salary_effective_date; NULL = bằng effective_date). effective_date vẫn là ngày bắt đầu
-- hiệu lực, created_at vẫn là ngày tạo bản ghi. Cả ba cột nullable, dữ liệu cũ để NULL (giao diện hiện "—").
-- Hết effective_to không tự khôi phục chức vụ cũ; chỉ là nhãn "Đã hết hiệu lực".
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE hrm_schema.personnel_decisions
  ADD COLUMN IF NOT EXISTS issue_date date,
  ADD COLUMN IF NOT EXISTS effective_to date,
  ADD COLUMN IF NOT EXISTS salary_effective_date date;

-- Dữ liệu cũ đều NULL nên ràng buộc luôn đúng; thêm NOT VALID rồi VALIDATE để không giữ khoá mạnh lâu.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'personnel_decisions_effective_to_chk'
       AND conrelid = 'hrm_schema.personnel_decisions'::regclass
  ) THEN
    ALTER TABLE hrm_schema.personnel_decisions
      ADD CONSTRAINT personnel_decisions_effective_to_chk
      CHECK (effective_to IS NULL OR effective_to >= effective_date) NOT VALID;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'personnel_decisions_salary_effective_chk'
       AND conrelid = 'hrm_schema.personnel_decisions'::regclass
  ) THEN
    ALTER TABLE hrm_schema.personnel_decisions
      ADD CONSTRAINT personnel_decisions_salary_effective_chk
      CHECK (salary_effective_date IS NULL OR salary_effective_date >= effective_date) NOT VALID;
  END IF;
END $$;

ALTER TABLE hrm_schema.personnel_decisions VALIDATE CONSTRAINT personnel_decisions_effective_to_chk;
ALTER TABLE hrm_schema.personnel_decisions VALIDATE CONSTRAINT personnel_decisions_salary_effective_chk;

COMMENT ON COLUMN hrm_schema.personnel_decisions.issue_date IS 'Ngày ban hành (ký) quyết định; NULL với dữ liệu cũ';
COMMENT ON COLUMN hrm_schema.personnel_decisions.effective_to IS
  'Hiệu lực đến (tuỳ chọn). Hết hạn không tự khôi phục chức vụ cũ, chỉ hiển thị "Đã hết hiệu lực"';
COMMENT ON COLUMN hrm_schema.personnel_decisions.salary_effective_date IS
  'Ngày áp dụng lương mới khi khác ngày hiệu lực; NULL = bằng effective_date';
