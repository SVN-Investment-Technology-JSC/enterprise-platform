-- 0025: chat nội bộ của core — nhắc hẹn trong hội thoại (kiểu Zalo "Tạo nhắc hẹn").
-- * `remind_at`: giờ hẹn của lần nhắc TIẾP THEO (nhắc lặp được dời sang lần kế sau mỗi lần gửi). Với nhắc lặp, giờ gốc
--   (giờ-trong-ngày, thứ, ngày trong tháng) suy ra từ `anchor_at`.
-- * `fired_at`: giờ hẹn của lần đã gửi thông báo gần nhất; một nhắc "đến hạn gửi" khi `remind_at <= now` và
--   `fired_at` rỗng hoặc nhỏ hơn `remind_at`. Dấu này và sự kiện outbox ghi cùng một giao dịch nên không gửi trùng.
-- * `done_at`: đã đánh dấu hoàn thành, không nhắc nữa.
-- * `audience`: SELF = chỉ người tạo, ALL = mọi thành viên đang ở trong hội thoại.
-- Chỉ thêm bảng, chạy lại nhiều lần vẫn an toàn.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS chat_schema.reminders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES chat_schema.conversations(id) ON DELETE CASCADE,
  message_id uuid,
  title varchar(200) NOT NULL CHECK (char_length(btrim(title)) > 0),
  anchor_at timestamptz NOT NULL,
  remind_at timestamptz NOT NULL,
  repeat varchar(8) NOT NULL DEFAULT 'NONE' CHECK (repeat IN ('NONE', 'DAILY', 'WEEKLY', 'MONTHLY')),
  audience varchar(4) NOT NULL DEFAULT 'SELF' CHECK (audience IN ('SELF', 'ALL')),
  created_by uuid NOT NULL,
  fired_at timestamptz,
  done_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Danh sách của một hội thoại.
CREATE INDEX IF NOT EXISTS idx_chat_reminders_conversation
  ON chat_schema.reminders (conversation_id, remind_at);
-- Bộ quét của worker: chỉ các nhắc còn mở, theo giờ hẹn.
CREATE INDEX IF NOT EXISTS idx_chat_reminders_due
  ON chat_schema.reminders (remind_at) WHERE done_at IS NULL;
