-- Bảng lương: bước gửi duyệt/duyệt/từ chối trước khi chốt và lần điều chỉnh sau chốt (GĐ5).
--   * payroll_runs.run_kind: REGULAR (lần tính thường) hoặc ADJUSTMENT (lần điều chỉnh của kỳ đã chốt, trỏ adjusts_run_id
--     về bản đã chốt gần nhất). Lần cũ nhận REGULAR; bản gốc đã chốt không bị sửa.
--   * payroll_runs.submitted_by/submitted_at: người gửi duyệt. Các cột reviewer/approved/rejected đã có từ 0001.
--   * payroll_sod_settings.require_review: bắt buộc duyệt trước khi chốt. Mặc định bật; tenant đã từng chốt lương trước
--     migration này được đặt TẮT để giữ luồng đang chạy (chốt thẳng từ CALCULATED), quản trị tự bật khi sẵn sàng.
--   * payroll_sod_settings.separate_calc_approve: người duyệt phải khác người tính.
--   * payroll_employee_totals.adjustment_delta: chênh lệch của lần điều chỉnh so với bản chốt trước (tiền chi thêm/thu lại).
--   * Lần tính về DRAFT (đầu vào đổi, sửa điều chỉnh tay, mở lại bảng công...) thì bỏ dấu gửi duyệt/duyệt bằng trigger,
--     để mọi chỗ đưa về DRAFT (kể cả bản app cũ) đều phải gửi duyệt lại.
--   * Mỗi nhân viên một phiếu trong một lần tính: chỉ tạo chỉ mục duy nhất khi dữ liệu chưa trùng.
-- Chỉ thêm cột có mặc định hoặc cho phép NULL; bản app cũ không đọc cột mới nên vẫn chạy. Chạy lại được.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

ALTER TABLE hrm_schema.payroll_runs ADD COLUMN IF NOT EXISTS run_kind varchar(20) NOT NULL DEFAULT 'REGULAR';
ALTER TABLE hrm_schema.payroll_runs ADD COLUMN IF NOT EXISTS adjusts_run_id uuid REFERENCES hrm_schema.payroll_runs(id);
ALTER TABLE hrm_schema.payroll_runs ADD COLUMN IF NOT EXISTS submitted_by uuid;
ALTER TABLE hrm_schema.payroll_runs ADD COLUMN IF NOT EXISTS submitted_at timestamptz;
ALTER TABLE hrm_schema.payroll_runs DROP CONSTRAINT IF EXISTS payroll_runs_run_kind_check;
ALTER TABLE hrm_schema.payroll_runs ADD CONSTRAINT payroll_runs_run_kind_check
  CHECK (run_kind IN ('REGULAR','ADJUSTMENT') AND (run_kind = 'REGULAR' OR adjusts_run_id IS NOT NULL));
COMMENT ON COLUMN hrm_schema.payroll_runs.run_kind IS 'REGULAR: lần tính thường; ADJUSTMENT: lần điều chỉnh sau chốt (adjusts_run_id = bản đã chốt được điều chỉnh)';
CREATE INDEX IF NOT EXISTS idx_hrm_payroll_runs_period_kind
  ON hrm_schema.payroll_runs (tenant_id, payroll_period_id, run_kind, status);

ALTER TABLE hrm_schema.payroll_employee_totals ADD COLUMN IF NOT EXISTS adjustment_delta jsonb;
COMMENT ON COLUMN hrm_schema.payroll_employee_totals.adjustment_delta IS 'Lần điều chỉnh: chênh lệch so với bản chốt trước (tổng thu nhập, khấu trừ, thực lĩnh, từng khoản)';

-- Cờ duyệt: chỉ đặt giá trị cho tenant cũ ở lần thêm cột đầu tiên, chạy lại không ghi đè lựa chọn của quản trị.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'hrm_schema' AND table_name = 'payroll_sod_settings' AND column_name = 'require_review'
  ) THEN
    ALTER TABLE hrm_schema.payroll_sod_settings ADD COLUMN require_review boolean NOT NULL DEFAULT true;
    -- Tenant chưa có dòng cấu hình (coi như bật phân tách) nhưng đã chốt lương: tạo dòng giữ đúng hành vi đang chạy.
    INSERT INTO hrm_schema.payroll_sod_settings (tenant_id, separate_calc_finalize, separate_finalize_publish)
    SELECT DISTINCT tenant_id, true, true FROM hrm_schema.payroll_runs WHERE status = 'FINALIZED'
    ON CONFLICT (tenant_id) DO NOTHING;
    UPDATE hrm_schema.payroll_sod_settings s SET require_review = false
     WHERE EXISTS (SELECT 1 FROM hrm_schema.payroll_runs r WHERE r.tenant_id = s.tenant_id AND r.status = 'FINALIZED');
  END IF;
END $$;
ALTER TABLE hrm_schema.payroll_sod_settings ADD COLUMN IF NOT EXISTS separate_calc_approve boolean NOT NULL DEFAULT true;

CREATE OR REPLACE FUNCTION hrm_schema.payroll_runs_reset_review() RETURNS trigger AS $$
BEGIN
  IF NEW.status = 'DRAFT' AND OLD.status IS DISTINCT FROM 'DRAFT' THEN
    NEW.submitted_by := NULL;
    NEW.submitted_at := NULL;
    NEW.approved_by := NULL;
    NEW.approved_at := NULL;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_hrm_payroll_runs_reset_review ON hrm_schema.payroll_runs;
CREATE TRIGGER trg_hrm_payroll_runs_reset_review
  BEFORE UPDATE OF status ON hrm_schema.payroll_runs
  FOR EACH ROW EXECUTE FUNCTION hrm_schema.payroll_runs_reset_review();

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM hrm_schema.payslips GROUP BY payroll_run_id, employee_id HAVING count(*) > 1
  ) THEN
    CREATE UNIQUE INDEX IF NOT EXISTS uq_hrm_payslips_run_employee
      ON hrm_schema.payslips (payroll_run_id, employee_id);
  ELSE
    RAISE NOTICE 'payslips: có nhân viên nhiều phiếu trong một lần tính, bỏ qua chỉ mục duy nhất uq_hrm_payslips_run_employee';
  END IF;
END $$;
