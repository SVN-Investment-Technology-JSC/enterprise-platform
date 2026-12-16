-- Phụ lục hợp đồng lao động theo chuẩn 1Office:
--   * employment_contracts: trạng thái CANCELLED (huỷ phụ lục); amendment_changes = nội dung thay đổi có cấu trúc
--     (lương / phụ cấp, vị trí, thời hạn / loại HĐ, điều khoản khác); amendment_applied = những gì việc ký đã ghi (mức lương
--     mới, phụ cấp trước khi ký, thời hạn / loại HĐ gốc trước khi ký) để huỷ trả về đúng như cũ; source_decision_id = phụ lục
--     do quyết định nhân sự sinh ra; cancelled_* = ai huỷ, khi nào, lý do.
--   * employee_salary_profiles.source_contract_id: mức lương do phụ lục tạo (để xem lịch sử và huỷ cùng phụ lục).
--   * personnel_decisions: tuỳ chọn tự sinh phụ lục khi áp dụng (contract_amendment = DRAFT / SIGNED), đổi loại hợp đồng
--     (amendment_contract_type, amendment_effective_to) và phụ lục đã sinh (amendment_contract_id).
-- Chỉ thêm cột cho phép NULL và nới ràng buộc trạng thái; dữ liệu cũ không đổi, không gán quyền. Chạy lại được.
-- Thứ tự: đăng ký sau 0112-hrm-attendance-adjustments (PR #310); hai file độc lập, không đụng cùng bảng.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

-- Ràng buộc trạng thái do CREATE TABLE đặt tên tự động: tìm theo nội dung rồi thay bằng tên cố định.
DO $$
DECLARE c record;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
     WHERE conrelid = 'hrm_schema.employment_contracts'::regclass AND contype = 'c'
       AND pg_get_constraintdef(oid) ILIKE '%status%' AND pg_get_constraintdef(oid) ILIKE '%TERMINATED%'
  LOOP
    EXECUTE format('ALTER TABLE hrm_schema.employment_contracts DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;
ALTER TABLE hrm_schema.employment_contracts
  ADD CONSTRAINT employment_contracts_status_check
  CHECK (status IN ('DRAFT','ACTIVE','EXPIRED','TERMINATED','CANCELLED'));

ALTER TABLE hrm_schema.employment_contracts
  ADD COLUMN IF NOT EXISTS amendment_changes jsonb,
  ADD COLUMN IF NOT EXISTS amendment_applied jsonb,
  ADD COLUMN IF NOT EXISTS source_decision_id uuid,
  ADD COLUMN IF NOT EXISTS cancelled_at timestamptz,
  ADD COLUMN IF NOT EXISTS cancelled_by uuid,
  ADD COLUMN IF NOT EXISTS cancel_reason text;
COMMENT ON COLUMN hrm_schema.employment_contracts.amendment_changes IS
  'Phụ lục: nội dung thay đổi {kinds, salary, position, term, otherTerms}; NULL với hợp đồng gốc và phụ lục cũ';
COMMENT ON COLUMN hrm_schema.employment_contracts.amendment_applied IS
  'Phụ lục đã ký: dữ liệu trước khi ký và bản ghi đã tạo (mức lương, phụ cấp, thời hạn / loại HĐ gốc) để huỷ trả về';

CREATE INDEX IF NOT EXISTS idx_hrm_contract_parent
  ON hrm_schema.employment_contracts (tenant_id, parent_contract_id)
  WHERE parent_contract_id IS NOT NULL AND deleted_at IS NULL;

ALTER TABLE hrm_schema.employee_salary_profiles
  ADD COLUMN IF NOT EXISTS source_contract_id uuid;
COMMENT ON COLUMN hrm_schema.employee_salary_profiles.source_contract_id IS
  'Mức lương do phụ lục hợp đồng tạo khi ký';

-- Quyết định nhân sự (bảng có từ hrm 0032; bỏ qua nếu tenant chưa có).
DO $$
BEGIN
  IF to_regclass('hrm_schema.personnel_decisions') IS NOT NULL THEN
    ALTER TABLE hrm_schema.personnel_decisions
      ADD COLUMN IF NOT EXISTS contract_amendment varchar(10),
      ADD COLUMN IF NOT EXISTS amendment_contract_type varchar(100),
      ADD COLUMN IF NOT EXISTS amendment_effective_to date,
      ADD COLUMN IF NOT EXISTS amendment_contract_id uuid;
    ALTER TABLE hrm_schema.personnel_decisions
      DROP CONSTRAINT IF EXISTS personnel_decisions_contract_amendment_check;
    ALTER TABLE hrm_schema.personnel_decisions
      ADD CONSTRAINT personnel_decisions_contract_amendment_check
      CHECK (contract_amendment IS NULL OR contract_amendment IN ('DRAFT','SIGNED'));
    COMMENT ON COLUMN hrm_schema.personnel_decisions.contract_amendment IS
      'Tự sinh phụ lục hợp đồng khi áp dụng: DRAFT = nháp, SIGNED = ký luôn; NULL = không tạo';
  END IF;
END $$;
