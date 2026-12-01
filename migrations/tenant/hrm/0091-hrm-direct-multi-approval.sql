-- Duyệt trực tiếp (mode DIRECT) có từ 2 người duyệt (chức danh chỉ định / quản lý trực tiếp + chức danh dự phòng):
--  - direct_approval_mode: ANY (mặc định, hành vi cũ: một người duyệt là đủ) | ALL (mỗi chức danh/người phải duyệt).
--  - direct_approval_decisions: lượt duyệt của từng suất (PRIMARY = chức danh chỉ định / quản lý trực tiếp,
--    FALLBACK = chức danh dự phòng) theo phiên bản nội dung đơn (request_version = updated_at của đơn lúc duyệt);
--    sửa đơn làm đổi phiên bản nên các lượt duyệt cũ tự hết hiệu lực. UNIQUE theo suất + phiên bản: không tính trùng.
-- Idempotent; chưa áp thì code chạy như cũ (ANY).
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE hrm_schema.request_procedure_bindings
  ADD COLUMN IF NOT EXISTS direct_approval_mode text NOT NULL DEFAULT 'ANY';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'request_procedure_bindings_direct_approval_mode_chk'
  ) THEN
    ALTER TABLE hrm_schema.request_procedure_bindings
      ADD CONSTRAINT request_procedure_bindings_direct_approval_mode_chk
      CHECK (direct_approval_mode IN ('ANY', 'ALL'));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS hrm_schema.direct_approval_decisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  request_kind text NOT NULL,
  request_id uuid NOT NULL,
  slot text NOT NULL CHECK (slot IN ('PRIMARY', 'FALLBACK')),
  request_version text NOT NULL,
  decision text NOT NULL DEFAULT 'APPROVED' CHECK (decision IN ('APPROVED')),
  user_id uuid NOT NULL,
  user_name text,
  override boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT direct_approval_decisions_slot_uq UNIQUE (tenant_id, request_kind, request_id, request_version, slot)
);

CREATE INDEX IF NOT EXISTS direct_approval_decisions_request_idx
  ON hrm_schema.direct_approval_decisions (tenant_id, request_kind, request_id);
