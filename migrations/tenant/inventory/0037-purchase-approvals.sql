SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

-- Duyệt đơn mua: người gửi duyệt, vòng duyệt (tăng khi thu hồi hoặc sửa lại sau khi bị từ chối), lý do từ chối.
ALTER TABLE inventory_schema.purchase_orders ADD COLUMN IF NOT EXISTS submitted_by UUID;
ALTER TABLE inventory_schema.purchase_orders ADD COLUMN IF NOT EXISTS submitted_at TIMESTAMPTZ;
ALTER TABLE inventory_schema.purchase_orders ADD COLUMN IF NOT EXISTS reject_note TEXT;
ALTER TABLE inventory_schema.purchase_orders ADD COLUMN IF NOT EXISTS approval_round INTEGER NOT NULL DEFAULT 1;

-- Mỗi người một quyết định trong mỗi vòng; mỗi "suất" duyệt (chức danh chính, dự phòng, người đích danh) chỉ một lần.
-- slot: 'P' chức danh chính, 'F' chức danh dự phòng, 'U:<id>' người đích danh, 'OVERRIDE' quản lý duyệt thay.
CREATE TABLE IF NOT EXISTS inventory_schema.purchase_order_approvals (
    order_id UUID NOT NULL REFERENCES inventory_schema.purchase_orders(id) ON DELETE CASCADE,
    round INTEGER NOT NULL,
    user_id UUID NOT NULL,
    slot VARCHAR(60) NOT NULL,
    decision VARCHAR(20) NOT NULL CHECK (decision IN ('APPROVED', 'REJECTED')),
    decided_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    note TEXT,
    PRIMARY KEY (order_id, round, user_id),
    UNIQUE (order_id, round, slot)
);
