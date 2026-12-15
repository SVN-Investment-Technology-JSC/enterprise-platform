-- 0054: Lịch sử điều chỉnh chuyến điều xe (Lịch biểu). Mỗi dòng là một lần xếp, duyệt, sửa, huỷ hoặc khôi phục một chuyến: người làm
-- (bản chụp tên), lúc nào, các trường đổi từ giá trị cũ sang mới (đã đổi thành tên dễ đọc: biển số, tên tài xế, giờ), lý do, đăng ký gốc.
-- Chỉ thêm bảng mới; không đụng bảng cũ, không gán quyền; chạy lại nhiều lần vẫn an toàn. Chuyến bị xoá hẳn thì lịch sử đi theo (ON DELETE CASCADE).
-- Chưa chạy migration này thì code vẫn chạy: lịch sử báo "chưa khả dụng", điều chỉnh không bắt buộc lý do.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS core_schema.calendar_fleet_dispatch_history (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    dispatch_id     UUID NOT NULL REFERENCES core_schema.calendar_dispatches(id) ON DELETE CASCADE,
    request_id      UUID,
    action          VARCHAR(12) NOT NULL CHECK (action IN ('CREATED', 'APPROVED', 'UPDATED', 'CANCELLED', 'RESTORED')),
    actor_user_id   UUID,
    actor_name      VARCHAR(255),
    reason          TEXT,
    changes         JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(changes) = 'array'),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_calendar_fleet_dispatch_history
    ON core_schema.calendar_fleet_dispatch_history (dispatch_id, created_at DESC);
