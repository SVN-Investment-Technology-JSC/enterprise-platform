-- 0103: Kết nối bảng công đã khoá với tính lương theo chính sách (GĐ4).
--   leave_types.payroll_category       nhóm tính lương của loại nghỉ: ANNUAL (phép năm), PAID_PERSONAL (việc riêng có lương),
--                                      UNPAID (không lương), SOCIAL_INSURANCE (chế độ BHXH), COMP_OFF (nghỉ bù).
--                                      NULL = tự động theo cờ cũ (is_annual -> ANNUAL, comp_off -> COMP_OFF, paid -> PAID_PERSONAL,
--                                      còn lại UNPAID). Không đổi luật phép; dữ liệu cũ giữ NULL nên kết quả như suy từ cờ.
--   payroll_variable_inputs            số nhập theo THÁNG (YYYY-MM) cho khoản KPI / số tiền thực tế của chính sách lương;
--                                      nhập được trước khi lập bảng lương. Sửa bị chặn khi tháng đã có lần lương chốt (ứng dụng kiểm).
--   payroll_employee_totals.input_snapshot  số liệu đầu vào đã dùng khi tính (đoạn ngày, hồ sơ lương, dòng chính sách, số nhập,
--                                      tổng công); lần lương đã chốt giữ nguyên số đã dùng dù đầu vào đổi về sau.
-- Chỉ thêm cột/bảng mới, không đụng dữ liệu cũ. Chạy lại nhiều lần vẫn an toàn.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE hrm_schema.leave_types ADD COLUMN IF NOT EXISTS payroll_category VARCHAR(20);
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'ck_leave_types_payroll_category' AND conrelid = 'hrm_schema.leave_types'::regclass
  ) THEN
    ALTER TABLE hrm_schema.leave_types ADD CONSTRAINT ck_leave_types_payroll_category
      CHECK (payroll_category IS NULL OR payroll_category IN ('ANNUAL', 'PAID_PERSONAL', 'UNPAID', 'SOCIAL_INSURANCE', 'COMP_OFF'));
  END IF;
END $$;
COMMENT ON COLUMN hrm_schema.leave_types.payroll_category IS
  'Nhóm tính lương của loại nghỉ; NULL = suy từ cờ (is_annual, comp_off, paid). Chỉ dùng khi tính lương, không đổi luật phép';

CREATE TABLE IF NOT EXISTS hrm_schema.payroll_variable_inputs (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    UUID NOT NULL,
    month        CHAR(7) NOT NULL CHECK (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
    employee_id  UUID NOT NULL REFERENCES hrm_schema.employee_profiles(employee_id),
    pay_item_id  UUID NOT NULL REFERENCES hrm_schema.pay_items(id),
    value        NUMERIC(18, 4) NOT NULL,
    note         VARCHAR(500),
    updated_by   UUID,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_payroll_variable_inputs UNIQUE (tenant_id, month, employee_id, pay_item_id)
);
CREATE INDEX IF NOT EXISTS idx_payroll_variable_inputs_employee
    ON hrm_schema.payroll_variable_inputs (tenant_id, employee_id, month);
COMMENT ON TABLE hrm_schema.payroll_variable_inputs IS
  'Số nhập theo tháng (%KPI, số tiền thực tế) cho khoản lương của chính sách; biến KPI_<mã khoản> / INPUT_<mã khoản> khi tính';

ALTER TABLE hrm_schema.payroll_employee_totals ADD COLUMN IF NOT EXISTS input_snapshot JSONB;
