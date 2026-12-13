SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '120s';

-- Nhật ký xử lý chứng từ kho, CHỈ GHI THÊM: mỗi lần lập, sửa, gửi duyệt, duyệt, từ chối, ghi sổ, huỷ, đảo là một dòng
-- (ai, lúc nào, ghi chú, có phải người lập tự duyệt). Các cột *_by/*_at trên stock_documents chỉ giữ lần gần nhất nên
-- bị từ chối rồi gửi lại là mất dấu lần trước; nhật ký này giữ đủ. Người lập được tự duyệt (Posotec, 2026-12-13) nên
-- việc tự duyệt phải để lại dấu vết rõ ràng ở đây.
CREATE TABLE IF NOT EXISTS inventory_schema.stock_document_events (
    id BIGSERIAL PRIMARY KEY,
    document_id UUID NOT NULL REFERENCES inventory_schema.stock_documents(id),
    action VARCHAR(20) NOT NULL CHECK (action IN
        ('CREATED', 'UPDATED', 'SUBMITTED', 'APPROVED', 'REJECTED', 'POSTED', 'CANCELLED', 'REVERSED')),
    actor_id UUID,
    self_approved BOOLEAN NOT NULL DEFAULT false,
    note TEXT,
    occurred_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_stock_document_events_document
    ON inventory_schema.stock_document_events (document_id, occurred_at, id);

CREATE OR REPLACE FUNCTION inventory_schema.stock_document_events_immutable()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'Nhật ký chứng từ kho chỉ ghi thêm, không sửa hoặc xoá.';
END;
$$;

DROP TRIGGER IF EXISTS trg_stock_document_events_immutable ON inventory_schema.stock_document_events;
CREATE TRIGGER trg_stock_document_events_immutable
    BEFORE UPDATE OR DELETE ON inventory_schema.stock_document_events
    FOR EACH ROW EXECUTE FUNCTION inventory_schema.stock_document_events_immutable();

-- Dựng lại nhật ký cho chứng từ đã có từ các cột lần gần nhất (chạy lại không nhân đôi: chỉ chứng từ chưa có dòng nào).
INSERT INTO inventory_schema.stock_document_events (document_id, action, actor_id, self_approved, note, occurred_at)
SELECT d.id, e.action, e.actor_id, e.self_approved, e.note, e.occurred_at
  FROM inventory_schema.stock_documents d
  CROSS JOIN LATERAL (VALUES
      ('CREATED', d.created_by, false, NULL::text, d.created_at),
      ('SUBMITTED', d.submitted_by, false, NULL, d.submitted_at),
      ('APPROVED', d.approved_by, d.approved_by IS NOT NULL AND d.approved_by = d.created_by, NULL, d.approved_at),
      ('REJECTED', d.rejected_by, false, d.reject_reason, d.rejected_at),
      ('POSTED', d.posted_by, false, NULL, d.posted_at),
      ('CANCELLED', d.cancelled_by, false, NULL, d.cancelled_at)
  ) AS e(action, actor_id, self_approved, note, occurred_at)
 WHERE e.occurred_at IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM inventory_schema.stock_document_events x WHERE x.document_id = d.id);
