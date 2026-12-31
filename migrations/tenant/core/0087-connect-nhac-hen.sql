-- 0087: ERP Connect — nhắc hẹn trong chat với khách (như chat nội bộ, migration core 0025).
-- * `remind_at`: giờ hẹn của lần nhắc TIẾP THEO (nhắc lặp được dời sang lần kế sau mỗi lần gửi); giờ gốc của nhắc lặp suy ra từ `anchor_at`.
-- * `fired_at`: giờ hẹn của lần đã gửi gần nhất; "đến hạn gửi" khi `remind_at <= now` và `fired_at` rỗng hoặc nhỏ hơn `remind_at`.
--   Dấu này và sự kiện outbox ghi cùng một giao dịch nên không gửi trùng.
-- * `audience`: SELF = chỉ người tạo ("Nhắc tôi", ai cũng tạo được), ALL = cả cuộc (chỉ nhân viên tạo; khách nhận qua thông báo Connect).
-- * Người tạo là nhân viên hoặc khách (`created_by_type`, `created_by`); `created_by_name` là tên lúc tạo (khách không đọc bảng người dùng ERP).
-- Chỉ thêm bảng mới; chạy lại nhiều lần vẫn an toàn; api cũ không đọc bảng này. Không gán quyền.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS connect_schema.reminders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES connect_schema.conversations (id) ON DELETE CASCADE,
  message_id uuid,
  title varchar(200) NOT NULL CHECK (char_length(btrim(title)) > 0),
  anchor_at timestamptz NOT NULL,
  remind_at timestamptz NOT NULL,
  repeat varchar(8) NOT NULL DEFAULT 'NONE' CHECK (repeat IN ('NONE', 'DAILY', 'WEEKLY', 'MONTHLY')),
  audience varchar(4) NOT NULL DEFAULT 'SELF' CHECK (audience IN ('SELF', 'ALL')),
  created_by_type varchar(8) NOT NULL CHECK (created_by_type IN ('staff', 'customer')),
  created_by uuid NOT NULL,
  created_by_name varchar(200) NOT NULL DEFAULT '',
  fired_at timestamptz,
  done_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- Khách không tạo được nhắc cho cả cuộc (máy chủ cũng chặn).
  CONSTRAINT ck_connect_reminders_customer_self CHECK (created_by_type = 'staff' OR audience = 'SELF')
);

-- Danh sách của một hội thoại.
CREATE INDEX IF NOT EXISTS idx_connect_reminders_conversation
  ON connect_schema.reminders (conversation_id, remind_at);
-- Bộ quét của worker: chỉ các nhắc còn mở, theo giờ hẹn.
CREATE INDEX IF NOT EXISTS idx_connect_reminders_due
  ON connect_schema.reminders (remind_at) WHERE done_at IS NULL;

COMMENT ON TABLE connect_schema.reminders IS 'Nhắc hẹn trong chat với khách: Nhắc tôi (mọi người) hoặc cả cuộc (nhân viên tạo)';
