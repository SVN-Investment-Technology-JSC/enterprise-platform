-- Nhắc hẹn trong trao đổi của CÔNG VIỆC và trao đổi CHUNG CỦA DỰ ÁN (tab "Dự án & Công việc" của khung chat), kiểu Zalo
-- "Tạo nhắc hẹn". Cùng ngữ nghĩa với `chat_schema.reminders` của chat nội bộ (migration core 0025).
--  · `entity_type` + `entity_id` trỏ tới công việc ('work_item') hoặc dự án ('project') chứa luồng trao đổi; không khoá ngoại
--    tới `chat_channels` vì kênh chỉ sinh khi có tin đầu tiên mà nhắc hẹn có thể tạo trước đó.
--  · `remind_at`: giờ hẹn của lần nhắc TIẾP THEO (nhắc lặp được dời sang lần kế sau mỗi lần gửi); giờ gốc (giờ trong ngày, thứ,
--    ngày trong tháng, theo giờ Việt Nam) suy ra từ `anchor_at`.
--  · `fired_at`: giờ hẹn của lần đã gửi thông báo gần nhất; một nhắc "đến hạn gửi" khi `remind_at <= now` và `fired_at` rỗng
--    hoặc nhỏ hơn `remind_at`. Dấu này và sự kiện outbox ghi cùng một giao dịch nên không gửi trùng.
--  · `done_at`: đã đánh dấu hoàn thành, không nhắc nữa.
--  · `audience`: SELF = chỉ người tạo, ALL = mọi thành viên dự án chứa công việc/dự án đó.
--  · `created_by_name`: tên người tạo chụp lúc tạo (module Workspace không đọc bảng người dùng của core).
-- Chỉ thêm bảng, chạy lại nhiều lần vẫn an toàn; app cũ không đọc bảng này.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS workspace_schema.chat_reminders (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    entity_type      VARCHAR(16)  NOT NULL CHECK (entity_type IN ('work_item', 'project')),
    entity_id        UUID         NOT NULL,
    project_id       UUID         NOT NULL,
    message_id       UUID,
    title            VARCHAR(200) NOT NULL CHECK (char_length(btrim(title)) > 0),
    anchor_at        TIMESTAMPTZ  NOT NULL,
    remind_at        TIMESTAMPTZ  NOT NULL,
    repeat           VARCHAR(8)   NOT NULL DEFAULT 'NONE' CHECK (repeat IN ('NONE', 'DAILY', 'WEEKLY', 'MONTHLY')),
    audience         VARCHAR(4)   NOT NULL DEFAULT 'SELF' CHECK (audience IN ('SELF', 'ALL')),
    created_by       UUID         NOT NULL,
    created_by_name  TEXT         NOT NULL DEFAULT '',
    fired_at         TIMESTAMPTZ,
    done_at          TIMESTAMPTZ,
    created_at       TIMESTAMPTZ  NOT NULL DEFAULT now(),
    updated_at       TIMESTAMPTZ  NOT NULL DEFAULT now()
);

-- Danh sách của một công việc/dự án.
CREATE INDEX IF NOT EXISTS idx_workspace_chat_reminders_entity
    ON workspace_schema.chat_reminders (entity_type, entity_id, remind_at);
-- Bộ quét của worker: chỉ các nhắc còn mở, theo giờ hẹn.
CREATE INDEX IF NOT EXISTS idx_workspace_chat_reminders_due
    ON workspace_schema.chat_reminders (remind_at) WHERE done_at IS NULL;
