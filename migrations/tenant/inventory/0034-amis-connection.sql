SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '120s';

-- Kết nối MISA AMIS Kế toán (docs/amis-ke-toan.md). CHỈ THÊM BẢNG MỚI, không đụng bảng Kho cũ: công ty không bật tính năng
-- `feature.amis_accounting` thì các bảng này trống và Kho chạy như trước. Mã kết nối và token chỉ lưu dạng mã hoá
-- (AES-256-GCM, khoá AMIS_SECRET_KEY của inventory-api).

-- Một dòng cho cả công ty.
CREATE TABLE IF NOT EXISTS inventory_schema.amis_connection (
    id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    enabled BOOLEAN NOT NULL DEFAULT false,
    -- pull: AMIS là gốc, ERP lấy danh mục + tồn kho về. push: ERP là gốc, đẩy phiếu kho lên AMIS (giai đoạn 2).
    mode VARCHAR(10) NOT NULL DEFAULT 'pull' CHECK (mode IN ('pull', 'push')),
    org_company_code VARCHAR(100),
    access_code_enc TEXT,
    access_token_enc TEXT,
    token_expires_at TIMESTAMPTZ,
    interval_minutes INTEGER NOT NULL DEFAULT 15 CHECK (interval_minutes BETWEEN 5 AND 1440),
    status VARCHAR(20) NOT NULL DEFAULT 'unconfigured'
        CHECK (status IN ('unconfigured', 'ok', 'error', 'blocked')),
    last_error TEXT,
    last_error_code VARCHAR(60),
    blocked_until TIMESTAMPTZ,
    company_name VARCHAR(500),
    last_catalog_sync_at TIMESTAMPTZ,
    last_catalog_full_at TIMESTAMPTZ,
    last_balance_sync_at TIMESTAMPTZ,
    last_balance_full_at TIMESTAMPTZ,
    -- Mốc `last_sync_time` MISA trả về cho lần lấy phần thay đổi kế tiếp, theo từng loại (item, stock, unit, account_object, balance).
    cursors JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_by UUID,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Bản chụp danh mục AMIS (chỉ đọc trên ERP).
CREATE TABLE IF NOT EXISTS inventory_schema.amis_catalog (
    kind VARCHAR(20) NOT NULL CHECK (kind IN ('item', 'stock', 'unit', 'account_object')),
    amis_id VARCHAR(64) NOT NULL,
    code VARCHAR(200),
    name VARCHAR(500),
    unit_name VARCHAR(100),
    inactive BOOLEAN NOT NULL DEFAULT false,
    extra JSONB NOT NULL DEFAULT '{}'::jsonb,
    synced_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (kind, amis_id)
);
CREATE INDEX IF NOT EXISTS amis_catalog_code_idx ON inventory_schema.amis_catalog (kind, lower(code));

-- Tồn kho theo AMIS (không ghi đè tồn kho ERP `material_inventory`).
CREATE TABLE IF NOT EXISTS inventory_schema.amis_balances (
    stock_id VARCHAR(64) NOT NULL,
    item_id VARCHAR(64) NOT NULL,
    lot_no VARCHAR(200) NOT NULL DEFAULT '',
    stock_code VARCHAR(200),
    stock_name VARCHAR(500),
    item_code VARCHAR(200),
    item_name VARCHAR(500),
    quantity NUMERIC(20,4) NOT NULL DEFAULT 0,
    amount NUMERIC(20,2),
    unit_price NUMERIC(20,4),
    expiry_date DATE,
    synced_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (stock_id, item_id, lot_no)
);
CREATE INDEX IF NOT EXISTS amis_balances_item_idx ON inventory_schema.amis_balances (lower(item_code));

-- Nhật ký đồng bộ (không chứa mã bí mật). Giữ 200 dòng gần nhất.
CREATE TABLE IF NOT EXISTS inventory_schema.amis_sync_runs (
    id BIGSERIAL PRIMARY KEY,
    trigger VARCHAR(20) NOT NULL CHECK (trigger IN ('schedule', 'manual', 'test')),
    full_refresh BOOLEAN NOT NULL DEFAULT false,
    started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    finished_at TIMESTAMPTZ,
    ok BOOLEAN,
    counts JSONB NOT NULL DEFAULT '{}'::jsonb,
    error_code VARCHAR(60),
    error TEXT,
    started_by UUID
);
CREATE INDEX IF NOT EXISTS amis_sync_runs_started_idx ON inventory_schema.amis_sync_runs (started_at DESC);
