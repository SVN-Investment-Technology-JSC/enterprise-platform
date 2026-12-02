-- 0095: Lệnh điều động nhân viên (HRM). HCNS (quyền `hrm.secondment.manage`) lập lệnh điều động một nhân viên tới dự án /
-- phòng ban khác trong khoảng ngày, chọn người quản lý trực tiếp tạm thời (QLTT); lệnh được duyệt qua phân hệ Quy trình
-- (hồ sơ mở thay nhân viên được điều động). Hồ sơ hoàn thành thì lệnh "Có hiệu lực" và HRM ghi QLTT sang Core
-- (`core_schema.acting_managers`, core 0028) qua API nội bộ; sửa ngày sau khi duyệt không cần duyệt lại và có lịch sử.
-- Chỉ thêm bảng mới; chạy lại nhiều lần vẫn an toàn.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS hrm_schema.secondment_orders (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id               UUID NOT NULL,
    code                    VARCHAR(40) NOT NULL,
    employee_id             UUID NOT NULL,
    employee_user_id        UUID NOT NULL,
    destination             TEXT NOT NULL,
    project_id              UUID,
    project_label           TEXT,
    from_date               DATE NOT NULL,
    to_date                 DATE NOT NULL,
    acting_manager_user_id  UUID NOT NULL,
    reason                  TEXT,
    status                  VARCHAR(20) NOT NULL DEFAULT 'DRAFT'
                            CHECK (status IN ('DRAFT', 'PENDING', 'EFFECTIVE', 'REJECTED', 'CANCELLED')),
    definition_id           UUID,
    procedure_instance_id   UUID,
    procedure_instance_code VARCHAR(80),
    procedure_error         TEXT,
    core_synced_at          TIMESTAMPTZ,
    core_sync_error         TEXT,
    cancel_reason           TEXT,
    created_by              UUID NOT NULL,
    created_by_name         TEXT,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_secondment_orders_range CHECK (to_date >= from_date),
    CONSTRAINT ck_secondment_orders_not_self CHECK (acting_manager_user_id <> employee_user_id),
    CONSTRAINT uq_secondment_orders_code UNIQUE (tenant_id, code)
);

CREATE INDEX IF NOT EXISTS idx_secondment_orders_employee
    ON hrm_schema.secondment_orders (tenant_id, employee_id, from_date, to_date);
CREATE INDEX IF NOT EXISTS idx_secondment_orders_instance
    ON hrm_schema.secondment_orders (tenant_id, procedure_instance_id) WHERE procedure_instance_id IS NOT NULL;

-- Lịch sử lệnh: tạo, gửi duyệt, có hiệu lực, không duyệt, sửa ngày (cũ → mới), kết thúc sớm, huỷ.
CREATE TABLE IF NOT EXISTS hrm_schema.secondment_order_history (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   UUID NOT NULL,
    order_id    UUID NOT NULL REFERENCES hrm_schema.secondment_orders(id) ON DELETE CASCADE,
    action      VARCHAR(30) NOT NULL,
    old_from    DATE,
    old_to      DATE,
    new_from    DATE,
    new_to      DATE,
    note        TEXT,
    actor_id    UUID,
    actor_name  TEXT,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_secondment_order_history_order
    ON hrm_schema.secondment_order_history (tenant_id, order_id, created_at);

-- Cài đặt: các quy trình được chọn cho lệnh điều động và quy trình mặc định.
CREATE TABLE IF NOT EXISTS hrm_schema.secondment_settings (
    tenant_id              UUID PRIMARY KEY,
    definition_ids         UUID[] NOT NULL DEFAULT '{}',
    default_definition_id  UUID,
    updated_by             UUID,
    updated_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);
