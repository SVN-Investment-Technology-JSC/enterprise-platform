-- 0032: Điều xe trong Lịch biểu (chức năng độc lập, không gắn với đơn công tác, công việc hay sự cố).
-- calendar_vehicles / calendar_drivers: danh mục xe và tài xế do quản trị Lịch biểu khai báo.
-- calendar_dispatches: lịch điều xe theo khoảng giờ; mỗi xe (và mỗi tài xế) không được xếp trùng giờ, kiểm ở tầng ứng dụng
-- bằng cách khoá dòng xe/tài xế rồi dò chồng lấn (như đặt phòng họp). Chỉ thêm bảng mới; chạy lại nhiều lần vẫn an toàn.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS core_schema.calendar_vehicles (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    plate_no    VARCHAR(30) NOT NULL,
    name        VARCHAR(120) NOT NULL,
    seats       INTEGER NOT NULL DEFAULT 4 CHECK (seats > 0 AND seats <= 100),
    color       VARCHAR(7) NOT NULL DEFAULT '#0ea5e9',
    active      BOOLEAN NOT NULL DEFAULT TRUE,
    sort_order  INTEGER NOT NULL DEFAULT 0,
    note        TEXT,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_calendar_vehicles_plate ON core_schema.calendar_vehicles (upper(plate_no));

CREATE TABLE IF NOT EXISTS core_schema.calendar_drivers (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     UUID REFERENCES core_schema.users(id) ON DELETE SET NULL,
    name        VARCHAR(120) NOT NULL,
    phone       VARCHAR(30),
    license_no  VARCHAR(50),
    active      BOOLEAN NOT NULL DEFAULT TRUE,
    sort_order  INTEGER NOT NULL DEFAULT 0,
    note        TEXT,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_calendar_drivers_user ON core_schema.calendar_drivers (user_id) WHERE user_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS core_schema.calendar_dispatches (
    id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    vehicle_id         UUID NOT NULL REFERENCES core_schema.calendar_vehicles(id),
    driver_id          UUID REFERENCES core_schema.calendar_drivers(id),
    start_at           TIMESTAMPTZ NOT NULL,
    end_at             TIMESTAMPTZ NOT NULL,
    destination        VARCHAR(255),
    purpose            TEXT,
    passengers         INTEGER CHECK (passengers IS NULL OR (passengers >= 0 AND passengers <= 200)),
    requester_user_id  UUID REFERENCES core_schema.users(id) ON DELETE SET NULL,
    note               TEXT,
    status             VARCHAR(12) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'CANCELLED')),
    created_by         UUID NOT NULL,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_calendar_dispatches_range CHECK (end_at > start_at)
);
CREATE INDEX IF NOT EXISTS idx_calendar_dispatches_vehicle
    ON core_schema.calendar_dispatches (vehicle_id, start_at) WHERE status = 'ACTIVE';
CREATE INDEX IF NOT EXISTS idx_calendar_dispatches_driver
    ON core_schema.calendar_dispatches (driver_id, start_at) WHERE status = 'ACTIVE' AND driver_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_calendar_dispatches_window
    ON core_schema.calendar_dispatches (start_at, end_at) WHERE status = 'ACTIVE';
