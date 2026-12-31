SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

-- Duyệt đề xuất vật tư, duyệt theo Quy trình và đầu đề "Mua cho" của đơn mua.
--
-- 1. Đề xuất vật tư có thêm hai trạng thái trước OPEN: PENDING_APPROVAL (chờ duyệt) và REJECTED (bị từ chối). Đề xuất
--    sẵn có giữ nguyên OPEN/CLOSED/CANCELLED; tenant không bật duyệt đề xuất thì vẫn vào thẳng OPEN như trước.
ALTER TABLE inventory_schema.material_proposals DROP CONSTRAINT IF EXISTS material_proposals_status_check;
ALTER TABLE inventory_schema.material_proposals
    ADD CONSTRAINT material_proposals_status_check
    CHECK (status IN ('PENDING_APPROVAL', 'REJECTED', 'OPEN', 'CLOSED', 'CANCELLED'));

ALTER TABLE inventory_schema.material_proposals ADD COLUMN IF NOT EXISTS submitted_by UUID;
ALTER TABLE inventory_schema.material_proposals ADD COLUMN IF NOT EXISTS submitted_at TIMESTAMPTZ;
ALTER TABLE inventory_schema.material_proposals ADD COLUMN IF NOT EXISTS reject_note TEXT;
ALTER TABLE inventory_schema.material_proposals ADD COLUMN IF NOT EXISTS approval_round INTEGER NOT NULL DEFAULT 1;
-- Hồ sơ Quy trình khi cách duyệt là "Theo quy trình" (vòng duyệt hiện tại).
ALTER TABLE inventory_schema.material_proposals ADD COLUMN IF NOT EXISTS procedure_instance_id UUID;
ALTER TABLE inventory_schema.material_proposals ADD COLUMN IF NOT EXISTS procedure_instance_code VARCHAR(100);

-- Cùng dạng với purchase_order_approvals (mỗi người một quyết định mỗi vòng, mỗi suất một lần).
CREATE TABLE IF NOT EXISTS inventory_schema.material_proposal_approvals (
    proposal_id UUID NOT NULL REFERENCES inventory_schema.material_proposals(id) ON DELETE CASCADE,
    round INTEGER NOT NULL,
    user_id UUID NOT NULL,
    slot VARCHAR(60) NOT NULL,
    decision VARCHAR(20) NOT NULL CHECK (decision IN ('APPROVED', 'REJECTED')),
    decided_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    note TEXT,
    PRIMARY KEY (proposal_id, round, user_id),
    UNIQUE (proposal_id, round, slot)
);

CREATE INDEX IF NOT EXISTS idx_material_proposals_procedure
    ON inventory_schema.material_proposals (procedure_instance_id) WHERE procedure_instance_id IS NOT NULL;

-- 2. Đơn mua: hồ sơ Quy trình của vòng duyệt hiện tại và đầu đề "Mua cho".
ALTER TABLE inventory_schema.purchase_orders ADD COLUMN IF NOT EXISTS procedure_instance_id UUID;
ALTER TABLE inventory_schema.purchase_orders ADD COLUMN IF NOT EXISTS procedure_instance_code VARCHAR(100);
ALTER TABLE inventory_schema.purchase_orders ADD COLUMN IF NOT EXISTS purpose VARCHAR(20) NOT NULL DEFAULT 'STOCK';
ALTER TABLE inventory_schema.purchase_orders DROP CONSTRAINT IF EXISTS purchase_orders_purpose_check;
ALTER TABLE inventory_schema.purchase_orders
    ADD CONSTRAINT purchase_orders_purpose_check
    CHECK (purpose IN ('STOCK', 'SALES_ORDER', 'PROPOSAL', 'PROJECT', 'CONTRACT'));
-- Đối tượng "Mua cho" do người lập khai: [{ "type": "PROJECT", "code": "...", "label": "..." }].
ALTER TABLE inventory_schema.purchase_orders ADD COLUMN IF NOT EXISTS purpose_refs JSONB NOT NULL DEFAULT '[]'::jsonb;

CREATE INDEX IF NOT EXISTS idx_purchase_orders_procedure
    ON inventory_schema.purchase_orders (procedure_instance_id) WHERE procedure_instance_id IS NOT NULL;

-- Đơn đã có sẵn: dòng nào gắn nguồn đề xuất thì "Mua cho" là phiếu đề xuất.
UPDATE inventory_schema.purchase_orders o
   SET purpose = 'PROPOSAL'
 WHERE o.purpose = 'STOCK'
   AND EXISTS (
     SELECT 1 FROM inventory_schema.purchase_order_lines l
       JOIN inventory_schema.purchase_order_line_sources s ON s.order_line_id = l.id
      WHERE l.order_id = o.id);
