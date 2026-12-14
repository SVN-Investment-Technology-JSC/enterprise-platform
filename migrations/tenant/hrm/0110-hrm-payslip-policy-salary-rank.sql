-- 0110: Cài đặt phiếu lương, chốt lương và quyền xem lương theo thứ tự chức vụ (đối chiếu 1Office).
--   payroll_policy_settings   một dòng mỗi tenant (không có dòng = mặc định trong code):
--     salary_rank_restrict          chức vụ thấp hơn không xem, sửa lương và phụ cấp của chức vụ cao hơn
--     salary_rank_exempt_user_ids   người được chỉ định, miễn luật trên
--     reopen_window_days            số ngày sau khi chốt còn được mở điều chỉnh (NULL = không giới hạn)
--     payslip_feedback_days         số ngày từ khi phát hành nhân viên còn trao đổi với HR (0 = tắt, NULL = không giới hạn)
--     payslip_history_months        nhân viên chỉ xem phiếu của N tháng gần nhất (NULL = tất cả)
--     payslip_hidden_item_codes     mã khoản lương không hiện trên phiếu của nhân viên
--     finalize_warnings             quy tắc cảnh báo khi chốt (bật/tắt, ngưỡng % chênh so với tháng trước)
--   position_ranks            thứ tự của chức danh trong sơ đồ tổ chức (số nhỏ = cao); chức danh chưa có dòng = chưa xếp thứ tự.
--                             Bảng riêng của HRM để không đổi bảng tổ chức của Core.
--   payslip_feedback          tin trao đổi, khiếu nại giữa nhân viên và HR trên một phiếu lương.
--   payslips.feedback_status  OPEN (chờ HR trả lời) / ANSWERED (HR đã trả lời); NULL = chưa có trao đổi.
-- Chỉ thêm bảng/cột mới; chạy lại nhiều lần vẫn an toàn.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS hrm_schema.payroll_policy_settings (
  tenant_id uuid PRIMARY KEY,
  salary_rank_restrict boolean NOT NULL DEFAULT false,
  salary_rank_exempt_user_ids uuid[] NOT NULL DEFAULT '{}',
  reopen_window_days integer CHECK (reopen_window_days IS NULL OR reopen_window_days BETWEEN 0 AND 3650),
  payslip_feedback_days integer DEFAULT 7 CHECK (payslip_feedback_days IS NULL OR payslip_feedback_days BETWEEN 0 AND 365),
  payslip_history_months integer CHECK (payslip_history_months IS NULL OR payslip_history_months BETWEEN 1 AND 600),
  payslip_hidden_item_codes text[] NOT NULL DEFAULT '{}',
  finalize_warnings jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS hrm_schema.position_ranks (
  tenant_id uuid NOT NULL,
  position_id uuid NOT NULL,
  rank_order integer NOT NULL CHECK (rank_order BETWEEN 1 AND 9999),
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, position_id)
);
COMMENT ON TABLE hrm_schema.position_ranks IS
  'Thứ tự chức vụ của chức danh (core_schema.organization_nodes category=position), số nhỏ = cao; dùng cho luật xem lương';

CREATE TABLE IF NOT EXISTS hrm_schema.payslip_feedback (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  payslip_id uuid NOT NULL REFERENCES hrm_schema.payslips(id) ON DELETE CASCADE,
  author_user_id uuid NOT NULL,
  author_side varchar(16) NOT NULL CHECK (author_side IN ('EMPLOYEE', 'HR')),
  body text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 2000),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_hrm_payslip_feedback_payslip ON hrm_schema.payslip_feedback (tenant_id, payslip_id, created_at);

ALTER TABLE hrm_schema.payslips ADD COLUMN IF NOT EXISTS feedback_status varchar(16);
ALTER TABLE hrm_schema.payslips ADD COLUMN IF NOT EXISTS feedback_updated_at timestamptz;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ck_hrm_payslips_feedback_status' AND conrelid = 'hrm_schema.payslips'::regclass
  ) THEN
    ALTER TABLE hrm_schema.payslips ADD CONSTRAINT ck_hrm_payslips_feedback_status
      CHECK (feedback_status IS NULL OR feedback_status IN ('OPEN', 'ANSWERED'));
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS idx_hrm_payslips_feedback ON hrm_schema.payslips (tenant_id, feedback_status, feedback_updated_at DESC)
  WHERE feedback_status IS NOT NULL;
