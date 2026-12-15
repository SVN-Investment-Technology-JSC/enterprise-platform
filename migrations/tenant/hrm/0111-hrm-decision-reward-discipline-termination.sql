-- Quyết định nhân sự theo chuẩn 1Office:
--   * 4 loại mới: REWARD (khen thưởng), DISCIPLINE (kỷ luật), RECEPTION (tiếp nhận), TERMINATION (chấm dứt HĐLĐ).
--   * decision_form: hình thức khen thưởng / kỷ luật, hoặc kiểu chấm dứt HĐLĐ (mã do ứng dụng kiểm).
--   * payroll_mode: khen thưởng / kỷ luật có tiền: PAYROLL = cộng (trừ) vào kỳ lương chứa ngày hiệu lực,
--     PAID = đã thanh toán ngoài lương. Bảng lương đọc tổng tiền của quyết định đã áp dụng thành biến BONUS_AMOUNT /
--     PENALTY_AMOUNT, nên nhiều quyết định cùng kỳ tự cộng dồn và huỷ quyết định là tự gỡ.
--   * personnel_decision_members: khen thưởng / kỷ luật áp cho nhiều người, mỗi người một số tiền.
--     personnel_decisions.employee_id vẫn giữ người đầu tiên để các màn hình cũ đọc được.
--   * personnel_decision_allowances: quyết định đổi phụ cấp kèm lương (khoản phụ cấp, mức cũ, mức mới; mức mới NULL = bỏ khoản).
-- Chỉ thêm loại, cột cho phép NULL và bảng mới; dữ liệu cũ không đổi. Chạy lại được.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

ALTER TABLE hrm_schema.personnel_decisions
  DROP CONSTRAINT IF EXISTS personnel_decisions_decision_type_check;
ALTER TABLE hrm_schema.personnel_decisions
  ADD CONSTRAINT personnel_decisions_decision_type_check
  CHECK (decision_type IN ('APPOINT','PROMOTE','TRANSFER','CONCURRENT','DISMISS','CHANGE_MANAGER','REVOKE','SALARY_ADJUST',
                           'REWARD','DISCIPLINE','RECEPTION','TERMINATION'));
ALTER TABLE hrm_schema.personnel_decisions
  DROP CONSTRAINT IF EXISTS ck_hrm_personnel_decision_target;
ALTER TABLE hrm_schema.personnel_decisions
  ADD CONSTRAINT ck_hrm_personnel_decision_target
  CHECK (decision_type IN ('DISMISS','CHANGE_MANAGER','SALARY_ADJUST','REWARD','DISCIPLINE','TERMINATION')
         OR to_position_node_id IS NOT NULL);

ALTER TABLE hrm_schema.personnel_decisions
  ADD COLUMN IF NOT EXISTS decision_form varchar(30),
  ADD COLUMN IF NOT EXISTS payroll_mode varchar(10);
ALTER TABLE hrm_schema.personnel_decisions
  DROP CONSTRAINT IF EXISTS personnel_decisions_payroll_mode_check;
ALTER TABLE hrm_schema.personnel_decisions
  ADD CONSTRAINT personnel_decisions_payroll_mode_check
  CHECK (payroll_mode IS NULL OR payroll_mode IN ('PAYROLL','PAID'));
COMMENT ON COLUMN hrm_schema.personnel_decisions.decision_form IS
  'Hình thức khen thưởng / kỷ luật, hoặc kiểu chấm dứt HĐLĐ; NULL với loại khác';
COMMENT ON COLUMN hrm_schema.personnel_decisions.payroll_mode IS
  'Khen thưởng / kỷ luật: PAYROLL = cộng (trừ) vào kỳ lương chứa ngày hiệu lực, PAID = đã thanh toán ngoài lương';

-- Bảng lương tìm quyết định đã áp dụng có tiền vào lương theo ngày hiệu lực.
CREATE INDEX IF NOT EXISTS idx_hrm_personnel_decisions_payroll
  ON hrm_schema.personnel_decisions (tenant_id, effective_date)
  WHERE status = 'APPLIED' AND payroll_mode = 'PAYROLL';

CREATE TABLE IF NOT EXISTS hrm_schema.personnel_decision_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  decision_id uuid NOT NULL REFERENCES hrm_schema.personnel_decisions(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL REFERENCES hrm_schema.employee_profiles(employee_id),
  sort_order integer NOT NULL DEFAULT 0,
  amount numeric(15,2) CHECK (amount IS NULL OR amount >= 0),
  -- Ảnh chụp chức danh / đơn vị lúc lập để danh sách đọc được dù người đó đổi chức danh sau này.
  position_name varchar(255),
  unit_name varchar(255),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_hrm_decision_member UNIQUE (decision_id, employee_id)
);
CREATE INDEX IF NOT EXISTS idx_hrm_decision_members_employee
  ON hrm_schema.personnel_decision_members (tenant_id, employee_id);
COMMENT ON TABLE hrm_schema.personnel_decision_members IS
  'Người được khen thưởng / kỷ luật của một quyết định, kèm số tiền từng người';

CREATE TABLE IF NOT EXISTS hrm_schema.personnel_decision_allowances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  decision_id uuid NOT NULL REFERENCES hrm_schema.personnel_decisions(id) ON DELETE CASCADE,
  pay_item_id uuid NOT NULL REFERENCES hrm_schema.pay_items(id),
  from_amount numeric(15,2),
  to_amount numeric(15,2) CHECK (to_amount IS NULL OR to_amount >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_hrm_decision_allowance UNIQUE (decision_id, pay_item_id)
);
COMMENT ON TABLE hrm_schema.personnel_decision_allowances IS
  'Thay đổi phụ cấp của quyết định: mức hàng tháng mới từ ngày áp dụng lương (to_amount NULL = bỏ khoản)';
