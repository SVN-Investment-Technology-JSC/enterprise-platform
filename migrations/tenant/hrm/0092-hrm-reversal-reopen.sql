-- HỦY PHÊ DUYỆT ĐƯA ĐƠN VỀ CHỜ DUYỆT. Trước đây hủy hiệu lực (reversal) đơn đã duyệt làm đơn thành CANCELLED và mời người
-- nộp lập đơn mới. Nay đơn quay lại PENDING (cùng mã, cùng lịch sử) để người duyệt xử lý lại, nên:
--  - một đơn có thể bị hủy phê duyệt nhiều lần (duyệt lại rồi hủy lại): bỏ ràng buộc một reversal / đơn, thêm `outcome`
--    (PENDING = đơn về chờ duyệt; CANCELLED = cách cũ, còn dùng cho đơn nghỉ bù hoặc đơn quy trình không còn cấu hình quy trình);
--  - đơn đi qua Procedure Engine chạy lại quy trình bằng một liên kết mới: các bảng đơn có hủy phê duyệt được thêm cột
--    `revision` (lần gửi quy trình; procedure_links.revision khớp với nó). Đơn cũ mặc định 1, đúng với liên kết hiện có.
-- Trigger hrm_workflow_guard không đổi: APPROVED -> PENDING không phải trạng thái cuối nên không bị chặn; lịch xe (0056) đã
-- có nhánh đưa CONFIRMED về PENDING. Code chưa thấy cột `outcome` thì giữ hành vi cũ (CANCELLED).
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

DO $$
DECLARE c record;
BEGIN
  -- Ràng buộc UNIQUE(tenant_id,request_kind,request_id) của 0018 (tên do PostgreSQL đặt): tìm theo cột rồi bỏ.
  FOR c IN
    SELECT con.conname
      FROM pg_constraint con
     WHERE con.conrelid = 'hrm_schema.request_reversals'::regclass AND con.contype = 'u'
       AND (SELECT array_agg(att.attname::text ORDER BY att.attname)
              FROM unnest(con.conkey) k JOIN pg_attribute att ON att.attrelid = con.conrelid AND att.attnum = k)
           = ARRAY['request_id', 'request_kind', 'tenant_id']
  LOOP
    EXECUTE format('ALTER TABLE hrm_schema.request_reversals DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;

ALTER TABLE hrm_schema.request_reversals
  ADD COLUMN IF NOT EXISTS outcome text NOT NULL DEFAULT 'CANCELLED';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'request_reversals_outcome_chk') THEN
    ALTER TABLE hrm_schema.request_reversals
      ADD CONSTRAINT request_reversals_outcome_chk CHECK (outcome IN ('CANCELLED', 'PENDING'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_hrm_request_reversals_request
  ON hrm_schema.request_reversals (tenant_id, request_kind, request_id, created_at DESC);

COMMENT ON COLUMN hrm_schema.request_reversals.outcome IS
  'Kết quả của lần hủy phê duyệt: PENDING = đơn về chờ duyệt (mặc định mới); CANCELLED = đơn bị hủy hẳn (cách cũ)';

ALTER TABLE hrm_schema.leave_requests ADD COLUMN IF NOT EXISTS revision integer NOT NULL DEFAULT 1;
ALTER TABLE hrm_schema.ot_requests ADD COLUMN IF NOT EXISTS revision integer NOT NULL DEFAULT 1;
ALTER TABLE hrm_schema.business_trip_requests ADD COLUMN IF NOT EXISTS revision integer NOT NULL DEFAULT 1;
ALTER TABLE hrm_schema.attendance_corrections ADD COLUMN IF NOT EXISTS revision integer NOT NULL DEFAULT 1;
ALTER TABLE hrm_schema.salary_advance_requests ADD COLUMN IF NOT EXISTS revision integer NOT NULL DEFAULT 1;

COMMENT ON COLUMN hrm_schema.leave_requests.revision IS 'Lần gửi quy trình của đơn (tăng khi hủy phê duyệt rồi chạy lại quy trình)';
