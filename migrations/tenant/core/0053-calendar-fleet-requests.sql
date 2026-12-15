-- 0053: Đăng ký xe và luồng duyệt của Điều xe (Lịch biểu).
-- calendar_fleet_requests: đăng ký xe của người dùng, chờ người có quyền duyệt xếp xe; duyệt xong máy chủ tạo một dòng
--   calendar_dispatches (dispatch_id) nên chuyến mới hiện lên lịch. Đăng ký chưa duyệt KHÔNG nằm trong calendar_dispatches,
--   nên lịch, kiểm trùng xe, báo cáo và nguồn tự động của Lịch không đổi gì.
-- calendar_fleet_settings: đúng một dòng cấu hình luồng duyệt (bật/tắt, người duyệt, người nhận thông báo).
-- Chỉ thêm bảng mới, không đụng bảng cũ, không gán quyền cho ai (quyền cấu hình ở trang Phân quyền); chạy lại nhiều lần vẫn an toàn.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS core_schema.calendar_fleet_requests (
    id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    requester_user_id     UUID NOT NULL,
    start_at              TIMESTAMPTZ NOT NULL,
    end_at                TIMESTAMPTZ NOT NULL,
    origin                VARCHAR(255),
    destination           VARCHAR(255),
    purpose               TEXT,
    passengers            INTEGER CHECK (passengers IS NULL OR (passengers >= 0 AND passengers <= 200)),
    passenger_user_ids    JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(passenger_user_ids) = 'array'),
    priority              VARCHAR(8) NOT NULL DEFAULT 'NORMAL' CHECK (priority IN ('LOW', 'NORMAL', 'HIGH', 'URGENT')),
    projects              JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(projects) = 'array'),
    preferred_vehicle_id  UUID REFERENCES core_schema.calendar_vehicles(id) ON DELETE SET NULL,
    notify_boss           BOOLEAN NOT NULL DEFAULT FALSE,
    notify_user_ids       JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(notify_user_ids) = 'array'),
    note                  TEXT,
    status                VARCHAR(10) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'RETURNED', 'CANCELLED')),
    decision_by           UUID,
    decision_at           TIMESTAMPTZ,
    decision_note         TEXT,
    dispatch_id           UUID REFERENCES core_schema.calendar_dispatches(id) ON DELETE SET NULL,
    created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_calendar_fleet_requests_range CHECK (end_at > start_at)
);
CREATE INDEX IF NOT EXISTS idx_calendar_fleet_requests_status
    ON core_schema.calendar_fleet_requests (status, start_at);
CREATE INDEX IF NOT EXISTS idx_calendar_fleet_requests_requester
    ON core_schema.calendar_fleet_requests (requester_user_id, created_at DESC);

-- Cấu hình luồng duyệt: đúng một dòng (id = 1). Mặc định BẬT: chưa ai được cấp quyền "Đăng ký xe" thì không có gì đổi.
CREATE TABLE IF NOT EXISTS core_schema.calendar_fleet_settings (
    id                 SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    requests_enabled   BOOLEAN NOT NULL DEFAULT TRUE,
    approver_user_ids  JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(approver_user_ids) = 'array'),
    notify_user_ids    JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(notify_user_ids) = 'array'),
    boss_user_ids      JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(boss_user_ids) = 'array'),
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO core_schema.calendar_fleet_settings (id) VALUES (1) ON CONFLICT DO NOTHING;
