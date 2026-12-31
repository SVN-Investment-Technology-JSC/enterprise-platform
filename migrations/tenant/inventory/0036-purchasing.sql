SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

-- Mua hàng của Kho: nhà cung cấp và đơn mua là thực thể của Kho (không phụ thuộc hồ sơ mua của Quy trình).
-- Mỗi dòng mua có thể phục vụ nhiều dòng đề xuất vật tư (gộp tự do) và một dòng đề xuất có thể nằm trong nhiều đơn
-- (tách tự do); số lượng dành cho từng dòng đề xuất ghi ở bảng nối. Không chia hàng khi nhập.
CREATE SEQUENCE IF NOT EXISTS inventory_schema.supplier_seq;
CREATE SEQUENCE IF NOT EXISTS inventory_schema.purchase_order_seq;

CREATE TABLE IF NOT EXISTS inventory_schema.suppliers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code VARCHAR(30) NOT NULL UNIQUE,
    name VARCHAR(200) NOT NULL,
    tax_code VARCHAR(30),
    contact_name VARCHAR(150),
    phone VARCHAR(40),
    email VARCHAR(200),
    address TEXT,
    note TEXT,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_by UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_suppliers_active_name ON inventory_schema.suppliers (is_active, name);

-- Trạng thái khai đủ từ đầu (duyệt ở Đợt 3, nhập theo đơn ở Đợt 4) để ràng buộc không phải đổi sau.
CREATE TABLE IF NOT EXISTS inventory_schema.purchase_orders (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code VARCHAR(30) NOT NULL UNIQUE,
    status VARCHAR(30) NOT NULL DEFAULT 'DRAFT'
        CHECK (status IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CANCELLED')),
    supplier_id UUID NOT NULL REFERENCES inventory_schema.suppliers(id),
    order_date DATE NOT NULL DEFAULT CURRENT_DATE,
    expected_on DATE,
    note TEXT,
    created_by UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    approved_by UUID,
    approved_at TIMESTAMPTZ,
    cancelled_by UUID,
    cancelled_at TIMESTAMPTZ,
    cancel_note TEXT
);

CREATE INDEX IF NOT EXISTS idx_purchase_orders_status ON inventory_schema.purchase_orders (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_purchase_orders_supplier ON inventory_schema.purchase_orders (supplier_id);

CREATE TABLE IF NOT EXISTS inventory_schema.purchase_order_lines (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id UUID NOT NULL REFERENCES inventory_schema.purchase_orders(id) ON DELETE CASCADE,
    line_no INTEGER NOT NULL,
    material_id UUID NOT NULL REFERENCES inventory_schema.materials(id),
    quantity NUMERIC(18, 3) NOT NULL CHECK (quantity > 0),
    unit_price NUMERIC(18, 2) NOT NULL DEFAULT 0 CHECK (unit_price >= 0),
    vat_rate NUMERIC(5, 2) CHECK (vat_rate IS NULL OR (vat_rate >= 0 AND vat_rate <= 100)),
    note TEXT,
    UNIQUE (order_id, line_no)
);

CREATE INDEX IF NOT EXISTS idx_purchase_order_lines_order ON inventory_schema.purchase_order_lines (order_id);
CREATE INDEX IF NOT EXISTS idx_purchase_order_lines_material ON inventory_schema.purchase_order_lines (material_id);

-- Dòng mua phục vụ dòng đề xuất nào, với số lượng bao nhiêu.
CREATE TABLE IF NOT EXISTS inventory_schema.purchase_order_line_sources (
    order_line_id UUID NOT NULL REFERENCES inventory_schema.purchase_order_lines(id) ON DELETE CASCADE,
    proposal_line_id UUID NOT NULL REFERENCES inventory_schema.material_proposal_lines(id),
    quantity NUMERIC(18, 3) NOT NULL CHECK (quantity > 0),
    PRIMARY KEY (order_line_id, proposal_line_id)
);

CREATE INDEX IF NOT EXISTS idx_purchase_order_line_sources_proposal ON inventory_schema.purchase_order_line_sources (proposal_line_id);
