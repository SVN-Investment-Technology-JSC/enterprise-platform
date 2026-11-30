-- Bảng số dư quỹ nghỉ bù theo năm (tương tự leave_balances), hỗ trợ bật/tắt lũy kế sang năm sau thay cho hết hạn theo lô tháng.
-- Chép dữ liệu hiện có từ hrm_schema.comp_off_ledger sang theo từng (tenant_id, employee_id, year).
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS hrm_schema.comp_off_balances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  year integer NOT NULL,
  opening_balance numeric(6,1) NOT NULL DEFAULT 0,
  accrued numeric(6,1) NOT NULL DEFAULT 0,
  adjusted numeric(6,1) NOT NULL DEFAULT 0,
  used numeric(6,1) NOT NULL DEFAULT 0,
  reserved numeric(6,1) NOT NULL DEFAULT 0,
  expired numeric(6,1) NOT NULL DEFAULT 0,
  remaining numeric(6,1) NOT NULL DEFAULT 0,
  carryover_remaining numeric(6,1) NOT NULL DEFAULT 0,
  carryover_expiry_date date,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_hrm_comp_off_balances_emp_year UNIQUE (tenant_id, employee_id, year)
);

CREATE INDEX IF NOT EXISTS idx_hrm_comp_off_balances_tenant_year
  ON hrm_schema.comp_off_balances (tenant_id, year);

WITH req_nets AS (
  SELECT tenant_id,
         employee_id,
         EXTRACT(YEAR FROM occurred_on)::int AS year,
         request_id,
         -sum(days) AS held,
         bool_or(kind = 'USAGE') AS is_used
  FROM hrm_schema.comp_off_ledger
  WHERE request_id IS NOT NULL AND kind IN ('RESERVE', 'USAGE', 'RELEASE')
  GROUP BY tenant_id, employee_id, EXTRACT(YEAR FROM occurred_on)::int, request_id
),
req_agg AS (
  SELECT tenant_id,
         employee_id,
         year,
         COALESCE(sum(held) FILTER (WHERE is_used), 0) AS used,
         COALESCE(sum(held) FILTER (WHERE NOT is_used), 0) AS reserved
  FROM req_nets
  GROUP BY tenant_id, employee_id, year
),
ledger_agg AS (
  SELECT tenant_id,
         employee_id,
         COALESCE(NULLIF(split_part(period_month, '-', 1), '')::int, EXTRACT(YEAR FROM occurred_on)::int) AS year,
         COALESCE(sum(days) FILTER (WHERE kind = 'ACCRUAL'), 0) AS accrued,
         COALESCE(sum(days) FILTER (WHERE kind = 'ADJUST'), 0) AS adjusted,
         -COALESCE(sum(days) FILTER (WHERE kind = 'EXPIRE'), 0) AS expired
  FROM hrm_schema.comp_off_ledger
  GROUP BY 1, 2, 3
)
INSERT INTO hrm_schema.comp_off_balances (
  tenant_id, employee_id, year, accrued, adjusted, used, reserved, expired, remaining
)
SELECT l.tenant_id,
       l.employee_id,
       l.year,
       l.accrued,
       l.adjusted,
       COALESCE(r.used, 0),
       COALESCE(r.reserved, 0),
       l.expired,
       l.accrued + l.adjusted - COALESCE(r.used, 0) - l.expired
FROM ledger_agg l
LEFT JOIN req_agg r ON r.tenant_id = l.tenant_id AND r.employee_id = l.employee_id AND r.year = l.year
ON CONFLICT (tenant_id, employee_id, year) DO NOTHING;
