SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

-- Phiếu bảo trì theo dõi đúng hồ sơ Quy trình gắn với nó.
--
-- 1. Lịch sử từng phiếu (occurrence_events): mỗi thao tác của phiếu là một dòng, ghi cùng transaction với thao tác.
--    Chỉ thêm, không sửa, không xoá.
-- 2. Bản chiếu hồ sơ Quy trình ngay trên phiếu: Bảo trì không đọc DB của Quy trình, chỉ nghe sự kiện và tự giữ bản của mình
--    để danh sách phiếu hiện bước, người xử lý, tiến độ và lý do bị từ chối mà không phải gọi sang Quy trình.
-- Mọi cột mới cho phép rỗng hoặc có mặc định nên bản app cũ vẫn chạy được với schema này.

CREATE TABLE IF NOT EXISTS maintenance_schema.occurrence_events (
  id uuid PRIMARY KEY,
  -- Thứ tự ghi: các dòng cùng một giây (ví dụ 'completed' rồi 'reopened' trong một thao tác) vẫn xếp đúng.
  seq bigint GENERATED ALWAYS AS IDENTITY,
  occurrence_id uuid NOT NULL REFERENCES maintenance_schema.occurrences(id),
  at timestamptz NOT NULL DEFAULT now(),
  type varchar(40) NOT NULL,
  actor_id uuid,
  actor_name varchar(180),
  summary text NOT NULL,
  detail jsonb,
  -- Khoá chống ghi trùng khi sự kiện từ Quy trình được giao lại; các thao tác của người dùng để trống.
  dedupe_key varchar(200)
);

CREATE INDEX IF NOT EXISTS occurrence_events_occurrence_idx
  ON maintenance_schema.occurrence_events (occurrence_id, at);

-- NULL trong chỉ mục duy nhất được coi là khác nhau nên dòng không có khoá không bao giờ đụng nhau.
CREATE UNIQUE INDEX IF NOT EXISTS occurrence_events_dedupe_idx
  ON maintenance_schema.occurrence_events (occurrence_id, dedupe_key);

ALTER TABLE maintenance_schema.occurrences
  -- Lần gửi sang Quy trình: 1 là lần đầu, tăng khi gửi lại sau khi hồ sơ bị từ chối hoặc huỷ.
  ADD COLUMN IF NOT EXISTS procedure_attempt integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS procedure_status varchar(20),
  ADD COLUMN IF NOT EXISTS procedure_step_name varchar(255),
  ADD COLUMN IF NOT EXISTS procedure_assignee_label varchar(255),
  ADD COLUMN IF NOT EXISTS procedure_steps_done integer,
  ADD COLUMN IF NOT EXISTS procedure_steps_total integer,
  ADD COLUMN IF NOT EXISTS procedure_checklist_done integer,
  ADD COLUMN IF NOT EXISTS procedure_checklist_total integer,
  ADD COLUMN IF NOT EXISTS procedure_rejection_reason text,
  -- Số thứ tự sự kiện đổi bước đã áp dụng gần nhất của hồ sơ hiện tại; sự kiện cũ hơn bị bỏ qua.
  ADD COLUMN IF NOT EXISTS procedure_last_sequence bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS procedure_updated_at timestamptz,
  -- Cách phiếu được đóng: theo hồ sơ Quy trình, đóng tay (phiếu không gắn quy trình), hay quản trị đóng tay khi hồ sơ chưa xong.
  ADD COLUMN IF NOT EXISTS completion_mode varchar(20);

ALTER TABLE maintenance_schema.occurrences
  DROP CONSTRAINT IF EXISTS maintenance_occurrence_procedure_status_check;
ALTER TABLE maintenance_schema.occurrences
  ADD CONSTRAINT maintenance_occurrence_procedure_status_check
  CHECK (procedure_status IS NULL OR procedure_status IN ('running','completed','rejected','cancelled','reversed'));

ALTER TABLE maintenance_schema.occurrences
  DROP CONSTRAINT IF EXISTS maintenance_occurrence_completion_mode_check;
ALTER TABLE maintenance_schema.occurrences
  ADD CONSTRAINT maintenance_occurrence_completion_mode_check
  CHECK (completion_mode IS NULL OR completion_mode IN ('procedure','manual','override'));

-- Điền ngược cho phiếu có từ trước (chạy lại an toàn: chỉ chạm dòng chưa có bản chiếu / chưa có cách đóng).
-- Phiếu đang xử lý đã có hồ sơ: coi hồ sơ đang chạy; trạng thái thật (nếu đã bị từ chối...) sẽ được cập nhật khi mở
-- chi tiết phiếu (Bảo trì hỏi tiến độ trực tiếp từ Quy trình) hoặc theo sự kiện kế tiếp.
UPDATE maintenance_schema.occurrences
   SET procedure_status = 'running', procedure_updated_at = now()
 WHERE procedure_instance_id IS NOT NULL
   AND procedure_status IS NULL
   AND status <> 'completed';

-- Phiếu đã đóng từ trước đều do người đóng tay.
UPDATE maintenance_schema.occurrences
   SET completion_mode = 'manual'
 WHERE status = 'completed'
   AND completion_mode IS NULL;
