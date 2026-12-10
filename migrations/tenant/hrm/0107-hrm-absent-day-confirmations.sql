SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

-- XÁC NHẬN NGÀY VẮNG CẢ CA: ngày có ca mà không chấm công và không có đơn nào phủ (nghỉ, công tác, vắng mặt) được ghi nhận
-- thành một dòng ở đây khi tính công. Nhân sự xác nhận là vắng thật (không lương, không phép) hoặc xử lý bằng cách tạo đơn vắng mặt /
-- giải trình hộ. Còn dòng PENDING thì không khoá được kỳ công. Khi tính lại mà ngày đó không còn vắng thì dòng chuyển RESOLVED.
-- Chỉ dòng CONFIRMED tính vào ABSENT_UNAUTHORIZED_DAYS khi tính lương (kỳ cũ chưa có dòng nào thì tính như trước).
CREATE TABLE IF NOT EXISTS hrm_schema.absent_day_confirmations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  work_date date NOT NULL,
  period_id uuid,
  shift_id uuid,
  absent_minutes integer NOT NULL DEFAULT 0 CHECK (absent_minutes >= 0),
  status varchar(20) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','CONFIRMED','RESOLVED')),
  confirmed_by uuid,
  confirmed_at timestamptz,
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT absent_day_confirmations_uniq UNIQUE (tenant_id, employee_id, work_date)
);
CREATE INDEX IF NOT EXISTS idx_hrm_absent_day_conf_period ON hrm_schema.absent_day_confirmations (tenant_id, period_id, status);
CREATE INDEX IF NOT EXISTS idx_hrm_absent_day_conf_status ON hrm_schema.absent_day_confirmations (tenant_id, status, work_date);
COMMENT ON TABLE hrm_schema.absent_day_confirmations IS 'Ngày vắng cả ca không có đơn phủ chờ nhân sự xác nhận; PENDING chặn khoá kỳ công';

-- Đơn giản hoá: lý do vắng mặt chỉ còn có lương / không lương. Có lương = khoảng vắng tính như đã làm; cờ cũ counts_as_work luôn bằng paid.
UPDATE hrm_schema.request_reasons SET counts_as_work = paid
 WHERE kind = 'ABSENCE' AND counts_as_work IS DISTINCT FROM paid;

-- Bỏ diễn giải mặc định cũ (chỉ khi chưa bị sửa tay): lý do vắng mặt và loại đơn hệ thống.
UPDATE hrm_schema.request_reasons SET description = ''
 WHERE kind = 'ABSENCE' AND code IN ('ABS_COMPANY','ABS_FAMILY','ABS_PERSONAL','ABS_MEDICAL','ABS_OTHER')
   AND description IN (
     'Vắng mặt để đi làm việc cho công ty, vẫn tính công và có lương',
     'Vắng mặt có phép vì việc gia đình, không tính công, không lương',
     'Ra ngoài giải quyết việc cá nhân, không tính công, không lương',
     'Vắng mặt đi khám bệnh, không tính công, vẫn hưởng lương',
     'Lý do khác, cần mô tả cụ thể');
-- Khám bệnh mặc định có lương (đã có lương từ bản 0106): giữ nguyên cờ paid, chỉ đồng bộ counts_as_work ở câu trên.

UPDATE hrm_schema.request_reason_categories
   SET description = 'Vắng mặt một khoảng giờ trong ca'
 WHERE upper(code) = 'ABSENCE' AND is_system
   AND description = 'Vắng mặt một khoảng giờ trong ca: có phép theo lý do, tính công hoặc không, có lương hoặc không.';
