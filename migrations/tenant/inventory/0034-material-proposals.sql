SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

-- Đề xuất vật tư: phiếu Kho nhận khi một đơn bán xác nhận mà tồn không đủ (Bán hàng gọi API nội bộ), để thủ kho biết
-- phần thiếu và lên kế hoạch mua hoặc điều chuyển. Phiếu chỉ ghi nhận nhu cầu, không giữ hay xuất hàng.
CREATE SEQUENCE IF NOT EXISTS inventory_schema.material_proposal_seq;

CREATE TABLE IF NOT EXISTS inventory_schema.material_proposals (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code VARCHAR(30) NOT NULL UNIQUE,
    status VARCHAR(20) NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'CLOSED', 'CANCELLED')),
    source_type VARCHAR(50) NOT NULL,
    source_id UUID NOT NULL,
    source_code VARCHAR(100),
    note TEXT,
    idempotency_key VARCHAR(200) NOT NULL UNIQUE,
    request_hash VARCHAR(64) NOT NULL,
    created_by UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    closed_by UUID,
    closed_at TIMESTAMPTZ,
    close_note TEXT
);

CREATE INDEX IF NOT EXISTS idx_material_proposals_status ON inventory_schema.material_proposals (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_material_proposals_source ON inventory_schema.material_proposals (source_type, source_id);

CREATE TABLE IF NOT EXISTS inventory_schema.material_proposal_lines (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    proposal_id UUID NOT NULL REFERENCES inventory_schema.material_proposals(id) ON DELETE CASCADE,
    line_no INTEGER NOT NULL,
    material_id UUID NOT NULL REFERENCES inventory_schema.materials(id),
    warehouse_id UUID REFERENCES inventory_schema.warehouses(id),
    quantity NUMERIC(18, 3) NOT NULL CHECK (quantity > 0),
    UNIQUE (proposal_id, line_no)
);

CREATE INDEX IF NOT EXISTS idx_material_proposal_lines_proposal ON inventory_schema.material_proposal_lines (proposal_id);
