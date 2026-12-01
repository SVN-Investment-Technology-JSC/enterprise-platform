-- Ngày lễ lặp lại hằng năm theo dương lịch (vd 01/01, 30/04 - 01/05, 02/09). Mỗi "series" giữ khuôn của ngày lễ
-- (ngày/tháng bắt đầu, số ngày liên tiếp, phạm vi, cách xử lý...); mỗi năm sinh MỘT dòng company_holidays riêng qua
-- đúng luồng tạo ngày lễ hiện có, nên lịch công, lịch nhân viên, kiểm tra xung đột đơn và nhật ký không đổi.
-- Dữ liệu cũ không đổi: các dòng company_holidays đã có có series_id NULL (ngày lễ tạo thủ công từng năm).
-- Một series chỉ sinh được một dòng cho mỗi năm (kể cả dòng đã huỷ) nên huỷ riêng một năm không bị sinh lại.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS hrm_schema.company_holiday_series (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  name varchar(180) NOT NULL,
  kind varchar(20) NOT NULL CHECK (kind IN ('HOLIDAY', 'SPECIAL')),
  -- Ngày bắt đầu theo dương lịch. 29/02 được lấy thành 28/02 ở năm không nhuận.
  start_month smallint NOT NULL CHECK (start_month BETWEEN 1 AND 12),
  start_day smallint NOT NULL CHECK (start_day BETWEEN 1 AND 31),
  -- Số ngày liên tiếp (to_date - from_date + 1); khoảng lễ được phép vắt qua giao năm.
  span_days smallint NOT NULL CHECK (span_days BETWEEN 1 AND 60),
  scope_type varchar(20) NOT NULL DEFAULT 'COMPANY' CHECK (scope_type IN ('COMPANY', 'UNIT', 'EMPLOYEES')),
  scope jsonb NOT NULL DEFAULT '{}',
  treatment varchar(10) NOT NULL DEFAULT 'OFF' CHECK (treatment IN ('OFF', 'SHIFT')),
  shift_id uuid REFERENCES hrm_schema.shift_definitions(id),
  paid boolean NOT NULL DEFAULT true,
  note text,
  status varchar(20) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'STOPPED')),
  start_year smallint NOT NULL CHECK (start_year BETWEEN 2000 AND 2100),
  stopped_at timestamptz,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (treatment = 'OFF' OR shift_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_hrm_company_holiday_series_active
  ON hrm_schema.company_holiday_series (tenant_id) WHERE status = 'ACTIVE';

ALTER TABLE hrm_schema.company_holidays
  ADD COLUMN IF NOT EXISTS series_id uuid REFERENCES hrm_schema.company_holiday_series(id);
CREATE INDEX IF NOT EXISTS idx_hrm_company_holidays_series
  ON hrm_schema.company_holidays (series_id) WHERE series_id IS NOT NULL;
-- Chốt chặn chống sinh trùng khi hai tiến trình cùng chạy: mỗi series một dòng cho mỗi năm bắt đầu.
CREATE UNIQUE INDEX IF NOT EXISTS uq_hrm_company_holidays_series_year
  ON hrm_schema.company_holidays (series_id, (EXTRACT(YEAR FROM from_date)::int)) WHERE series_id IS NOT NULL;
