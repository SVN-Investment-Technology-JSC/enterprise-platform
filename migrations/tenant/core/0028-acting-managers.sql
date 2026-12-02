-- 0028: Quản lý trực tiếp TẠM THỜI (QLTT) theo khoảng ngày, ngoài cây sơ đồ tổ chức.
-- Lệnh điều động của HRM khi có hiệu lực ghi một dòng ở đây qua API nội bộ của Core (Core là nơi duy nhất ghi bảng này).
-- Trong [from_date, to_date] (ngày theo giờ Việt Nam) quản lý trực tiếp của `user_id` là `manager_user_id`, thay cho quản lý
-- suy từ "Báo cáo cho" của chức danh; ngoài khoảng đó tự quay về như cũ, không cần tác vụ nền. Cây tổ chức không đổi.
-- `source_type`/`source_id` là chứng từ nguồn (lệnh điều động HRM) và là khoá idempotent khi ghi lại.
-- Chỉ thêm bảng mới; chạy lại nhiều lần vẫn an toàn. Bản app cũ không đọc bảng này.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS core_schema.acting_managers (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id         UUID NOT NULL REFERENCES core_schema.users(id) ON DELETE CASCADE,
    manager_user_id UUID NOT NULL REFERENCES core_schema.users(id) ON DELETE CASCADE,
    from_date       DATE NOT NULL,
    to_date         DATE NOT NULL,
    source_type     VARCHAR(40) NOT NULL,
    source_id       UUID NOT NULL,
    status          VARCHAR(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled')),
    note            TEXT,
    created_by      UUID,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_acting_managers_range CHECK (to_date >= from_date),
    CONSTRAINT ck_acting_managers_not_self CHECK (manager_user_id <> user_id),
    CONSTRAINT uq_acting_managers_source UNIQUE (source_type, source_id)
);

-- Tra quản lý tạm thời của một người theo ngày, và danh sách người một QLTT đang quản lý.
CREATE INDEX IF NOT EXISTS idx_acting_managers_user
    ON core_schema.acting_managers (user_id, from_date, to_date) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_acting_managers_manager
    ON core_schema.acting_managers (manager_user_id, from_date, to_date) WHERE status = 'active';
