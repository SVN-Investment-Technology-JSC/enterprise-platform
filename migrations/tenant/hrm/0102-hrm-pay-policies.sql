-- 0102: Chính sách lương chọn sẵn (GĐ3). Người cấu hình chọn "cách tính" có sẵn cho từng khoản lương và chỉ nhập thông số;
-- chính sách được dịch thành thành phần công thức cho bộ máy tính lương hiện có (một engine, một nơi lưu kết quả).
-- Bảng riêng, KHÔNG dùng `policies`: `policies` mỗi loại chỉ có một bản ghi ACTIVE cho mỗi tenant và màn chính sách chung đang đọc.
--   pay_items                       danh mục khoản lương (mã sinh tự động, ẩn với người dùng)
--   pay_policies / _versions        chính sách và phiên bản theo hiệu lực; `lines` = [{ payItemId, method, params }]
--   pay_policy_assignments          áp dụng cho Toàn công ty / Nhóm / Phòng ban / Chức vụ / Nhân viên, có hiệu lực từ-đến
--   payroll_employee_groups(_members) nhóm nhân viên do HR tạo, thành viên theo hiệu lực
-- Không chồng ngày giữa hai phân công ACTIVE cùng đối tượng: kiểm ở tầng ứng dụng. Chỉ thêm bảng mới, không đụng dữ liệu cũ;
-- tenant chưa có phân công nào vẫn tính lương bằng công thức PAYROLL cũ. Chạy lại nhiều lần vẫn an toàn.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS hrm_schema.pay_items (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   UUID NOT NULL,
    code        VARCHAR(41) NOT NULL CHECK (code ~ '^[A-Z][A-Z0-9_]{0,40}$'),
    name        VARCHAR(200) NOT NULL,
    category    VARCHAR(20) NOT NULL
                CHECK (category IN ('EARNING', 'ALLOWANCE', 'OVERTIME', 'INSURANCE', 'TAX', 'DEDUCTION')),
    taxable     BOOLEAN NOT NULL DEFAULT true,
    insurable   BOOLEAN NOT NULL DEFAULT false,
    sort_order  INTEGER NOT NULL DEFAULT 0,
    status      VARCHAR(20) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'INACTIVE')),
    system_key  VARCHAR(40),
    created_by  UUID,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_pay_items_code UNIQUE (tenant_id, code)
);
CREATE INDEX IF NOT EXISTS idx_pay_items_tenant ON hrm_schema.pay_items (tenant_id, status, sort_order);

CREATE TABLE IF NOT EXISTS hrm_schema.pay_policies (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   UUID NOT NULL,
    name        VARCHAR(200) NOT NULL,
    description TEXT,
    status      VARCHAR(20) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'INACTIVE')),
    created_by  UUID,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_pay_policies_tenant ON hrm_schema.pay_policies (tenant_id, status);

CREATE TABLE IF NOT EXISTS hrm_schema.pay_policy_versions (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id      UUID NOT NULL,
    policy_id      UUID NOT NULL REFERENCES hrm_schema.pay_policies(id) ON DELETE CASCADE,
    version_no     INTEGER NOT NULL CHECK (version_no > 0),
    effective_from DATE NOT NULL,
    effective_to   DATE,
    lines          JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(lines) = 'array'),
    status         VARCHAR(20) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SUPERSEDED')),
    created_by     UUID,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_pay_policy_versions_range CHECK (effective_to IS NULL OR effective_to >= effective_from),
    CONSTRAINT uq_pay_policy_versions_no UNIQUE (policy_id, version_no)
);
CREATE INDEX IF NOT EXISTS idx_pay_policy_versions_effective
    ON hrm_schema.pay_policy_versions (tenant_id, policy_id, effective_from, effective_to);

CREATE TABLE IF NOT EXISTS hrm_schema.payroll_employee_groups (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   UUID NOT NULL,
    name        VARCHAR(200) NOT NULL,
    description TEXT,
    status      VARCHAR(20) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'INACTIVE')),
    created_by  UUID,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_payroll_employee_groups_tenant ON hrm_schema.payroll_employee_groups (tenant_id, status);

CREATE TABLE IF NOT EXISTS hrm_schema.payroll_employee_group_members (
    tenant_id      UUID NOT NULL,
    group_id       UUID NOT NULL REFERENCES hrm_schema.payroll_employee_groups(id) ON DELETE CASCADE,
    employee_id    UUID NOT NULL,
    effective_from DATE NOT NULL,
    effective_to   DATE,
    created_by     UUID,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (group_id, employee_id, effective_from),
    CONSTRAINT ck_payroll_group_members_range CHECK (effective_to IS NULL OR effective_to >= effective_from)
);
CREATE INDEX IF NOT EXISTS idx_payroll_group_members_employee
    ON hrm_schema.payroll_employee_group_members (tenant_id, employee_id, effective_from, effective_to);

CREATE TABLE IF NOT EXISTS hrm_schema.pay_policy_assignments (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id      UUID NOT NULL,
    policy_id      UUID NOT NULL REFERENCES hrm_schema.pay_policies(id),
    scope_type     VARCHAR(20) NOT NULL CHECK (scope_type IN ('COMPANY', 'GROUP', 'UNIT', 'POSITION', 'EMPLOYEE')),
    scope_ref      UUID,
    effective_from DATE NOT NULL,
    effective_to   DATE,
    status         VARCHAR(20) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'CANCELLED')),
    note           TEXT,
    created_by     UUID,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_pay_policy_assignments_range CHECK (effective_to IS NULL OR effective_to >= effective_from),
    -- Toàn công ty không có đối tượng; các mức còn lại bắt buộc có (nhóm, đơn vị, chức vụ hoặc nhân viên).
    CONSTRAINT ck_pay_policy_assignments_scope CHECK ((scope_type = 'COMPANY') = (scope_ref IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_pay_policy_assignments_scope
    ON hrm_schema.pay_policy_assignments (tenant_id, scope_type, scope_ref, effective_from)
    WHERE status = 'ACTIVE';
CREATE INDEX IF NOT EXISTS idx_pay_policy_assignments_policy
    ON hrm_schema.pay_policy_assignments (tenant_id, policy_id);
