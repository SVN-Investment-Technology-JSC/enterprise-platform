-- 0013: Sự cố bảo trì từ CHAT KHÁCH HÀNG (SVN Connect, đợt 23/12 phần W5, mẫu màn 16–17).
-- * Mức ưu tiên 'Emergency' ("Khẩn cấp") cho PHIẾU (occurrences); lịch định kỳ giữ ba mức cũ (không đổi ràng buộc của schedules).
-- * Gắn khách: `crm_customer_id` (khách hàng CRM, không khoá ngoại sang crm_schema), `connect_conversation_id` (chat phiếu = nhóm Connect) và
--   `connect_message_id` (tin gốc của khách) để mở lại đúng đoạn chat. Bảo trì KHÔNG đọc connect_schema: Connect nghe sự kiện
--   `maintenance.incident.changed` mà Bảo trì ghi vào outbox cùng transaction với mỗi thay đổi của phiếu có chat.
-- * SLA: hạn phản hồi / hạn xử lý tính lúc ghi nhận theo cấu hình `incident.sla` (Cài đặt Bảo trì) hoặc giá trị nhập ở form.
-- * Check-in hiện trường của người xử lý, nghiệm thu của khách (Nghiệm thu / Chưa đạt kèm ghi chú; chưa đạt thì phiếu mở lại).
-- Chỉ thêm cột có thể rỗng và nới ràng buộc; chạy lại nhiều lần vẫn an toàn; bản app cũ không đọc cột mới. Bản app mới gặp DB chưa chạy 0013
-- vẫn ghi nhận sự cố như cũ (không SLA, không gắn chat) và từ chối mức Khẩn cấp bằng lỗi rõ ràng.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE maintenance_schema.occurrences
  ADD COLUMN IF NOT EXISTS crm_customer_id uuid,
  ADD COLUMN IF NOT EXISTS connect_conversation_id uuid,
  ADD COLUMN IF NOT EXISTS connect_message_id uuid,
  ADD COLUMN IF NOT EXISTS sla_response_due_at timestamptz,
  ADD COLUMN IF NOT EXISTS sla_resolve_due_at timestamptz,
  ADD COLUMN IF NOT EXISTS checked_in_at timestamptz,
  ADD COLUMN IF NOT EXISTS check_in_note varchar(200),
  ADD COLUMN IF NOT EXISTS acceptance_decision varchar(20),
  ADD COLUMN IF NOT EXISTS acceptance_note text,
  ADD COLUMN IF NOT EXISTS acceptance_by_name varchar(180),
  ADD COLUMN IF NOT EXISTS acceptance_at timestamptz;

COMMENT ON COLUMN maintenance_schema.occurrences.crm_customer_id IS 'Khách hàng CRM của sự cố (sự cố từ chat khách); null = sự cố nội bộ';
COMMENT ON COLUMN maintenance_schema.occurrences.connect_conversation_id IS 'Chat phiếu (hội thoại nhóm SVN Connect); có giá trị thì mọi thay đổi phát maintenance.incident.changed';
COMMENT ON COLUMN maintenance_schema.occurrences.connect_message_id IS 'Tin gốc của khách trong SVN Connect';
COMMENT ON COLUMN maintenance_schema.occurrences.acceptance_decision IS 'Khách nghiệm thu: accepted | rejected (chưa đạt, phiếu mở lại)';

ALTER TABLE maintenance_schema.occurrences
  DROP CONSTRAINT IF EXISTS maintenance_occurrence_acceptance_check;
ALTER TABLE maintenance_schema.occurrences
  ADD CONSTRAINT maintenance_occurrence_acceptance_check
  CHECK (acceptance_decision IS NULL OR acceptance_decision IN ('accepted', 'rejected'));

-- Ràng buộc mức ưu tiên của occurrences do 0002 đặt KHÔNG tên (Postgres tự đặt): tìm theo định nghĩa rồi thay bằng ràng buộc có tên, thêm 'Emergency'.
DO $$
DECLARE
  item record;
BEGIN
  FOR item IN
    SELECT conname FROM pg_constraint
     WHERE conrelid = 'maintenance_schema.occurrences'::regclass AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%priority%' AND conname <> 'maintenance_occurrence_priority_check'
  LOOP
    EXECUTE format('ALTER TABLE maintenance_schema.occurrences DROP CONSTRAINT %I', item.conname);
  END LOOP;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'maintenance_schema.occurrences'::regclass AND conname = 'maintenance_occurrence_priority_check'
       AND pg_get_constraintdef(oid) LIKE '%Emergency%'
  ) THEN
    ALTER TABLE maintenance_schema.occurrences DROP CONSTRAINT IF EXISTS maintenance_occurrence_priority_check;
    ALTER TABLE maintenance_schema.occurrences
      ADD CONSTRAINT maintenance_occurrence_priority_check CHECK (priority IN ('Emergency', 'High', 'Normal', 'Low'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS maintenance_occurrence_connect_idx
  ON maintenance_schema.occurrences (connect_conversation_id) WHERE connect_conversation_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS maintenance_occurrence_crm_customer_idx
  ON maintenance_schema.occurrences (crm_customer_id) WHERE crm_customer_id IS NOT NULL;
-- "Đang rảnh": đếm phiếu chưa đóng theo người được giao.
CREATE INDEX IF NOT EXISTS maintenance_occurrence_open_assignee_idx
  ON maintenance_schema.occurrences (assignee_id) WHERE status <> 'completed' AND assignee_id IS NOT NULL;
