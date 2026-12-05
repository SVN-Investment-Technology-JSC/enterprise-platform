-- Họp bằng link: cuộc họp bền (tên, mã link, người tạo, giờ dự kiến) của chat nội bộ. Phòng họp thật (người đang ở trong phòng) do realtime-api giữ tạm
-- trong Valkey, không nằm ở đây. Bảng mới hoàn toàn: bản app cũ không biết tới nên chạy bình thường với schema mới.
-- Mã link (12 ký tự, 60 bit ngẫu nhiên) là bí mật chia sẻ: duy nhất trong công ty; hết hạn khi quá 30 ngày kể từ lần dùng cuối hoặc khi người tạo thu hồi
-- (revoked_at). Hàng hết hạn/thu hồi giữ lại một thời gian rồi được dọn khi có người tạo cuộc họp mới.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS chat_schema.meetings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code varchar(12) NOT NULL,
  title varchar(120) NOT NULL,
  description varchar(1000),
  scheduled_at timestamptz,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  CONSTRAINT ck_chat_meetings_code CHECK (code ~ '^[0-9a-hjkmnp-tv-z]{12}$'),
  CONSTRAINT ck_chat_meetings_title CHECK (length(btrim(title)) > 0)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_chat_meetings_code ON chat_schema.meetings (code);
CREATE INDEX IF NOT EXISTS ix_chat_meetings_creator ON chat_schema.meetings (created_by, created_at DESC) WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS ix_chat_meetings_last_used ON chat_schema.meetings (last_used_at);
