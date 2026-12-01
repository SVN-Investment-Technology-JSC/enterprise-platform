-- 0020: Lịch biểu của core (chức năng chung, không thuộc phân hệ nào; xem docs/lich-bieu-thiet-ke.md).
-- Bảng nằm trong core_schema, tiền tố calendar_. Mỗi tenant một DB nên không có cột tenant_id (như chat core).
-- Thời điểm lưu timestamptz (UTC); giao diện và lịch lặp tính theo múi giờ Asia/Ho_Chi_Minh.
-- Lịch lặp: một dòng calendar_events + cột recurrence (jsonb) + exdates (các lần lặp đã xoá); các lần lặp
-- được mở rộng khi đọc, không lưu từng lần. series_end_at là mốc kết thúc của lần lặp cuối (tối đa 2 năm kể từ
-- lần đầu), dùng để lọc theo khoảng thời gian bằng chỉ mục.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS core_schema.calendar_event_types (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Loại có sẵn có mã cố định; loại tự thêm để null.
  code varchar(32),
  name varchar(80) NOT NULL CHECK (char_length(btrim(name)) > 0),
  color varchar(7) NOT NULL DEFAULT '#2563eb' CHECK (color ~ '^#[0-9a-fA-F]{6}$'),
  builtin boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_calendar_event_types_code
  ON core_schema.calendar_event_types(code) WHERE code IS NOT NULL;

INSERT INTO core_schema.calendar_event_types (code, name, color, builtin, sort_order) VALUES
  ('MEETING', 'Họp', '#2563eb', true, 10),
  ('TASK', 'Công việc', '#16a34a', true, 20),
  ('TRAINING', 'Đào tạo', '#9333ea', true, 30),
  ('OTHER', 'Khác', '#64748b', true, 40)
ON CONFLICT DO NOTHING;

-- Nguồn tự động lấy từ HRM: bật/tắt và màu.
CREATE TABLE IF NOT EXISTS core_schema.calendar_feed_settings (
  source varchar(16) PRIMARY KEY CHECK (source IN ('LEAVE', 'TRIP', 'BIRTHDAY', 'HOLIDAY')),
  enabled boolean NOT NULL DEFAULT true,
  color varchar(7) NOT NULL CHECK (color ~ '^#[0-9a-fA-F]{6}$'),
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO core_schema.calendar_feed_settings (source, enabled, color) VALUES
  ('LEAVE', true, '#f59e0b'),
  ('TRIP', true, '#0ea5e9'),
  ('BIRTHDAY', true, '#ec4899'),
  ('HOLIDAY', true, '#ef4444')
ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS core_schema.calendar_rooms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name varchar(120) NOT NULL CHECK (char_length(btrim(name)) > 0),
  location varchar(200),
  capacity integer CHECK (capacity IS NULL OR capacity > 0),
  equipment text[] NOT NULL DEFAULT '{}',
  color varchar(7) NOT NULL DEFAULT '#0ea5e9' CHECK (color ~ '^#[0-9a-fA-F]{6}$'),
  active boolean NOT NULL DEFAULT true,
  sort_order integer NOT NULL DEFAULT 0,
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS core_schema.calendar_tools (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name varchar(120) NOT NULL CHECK (char_length(btrim(name)) > 0),
  active boolean NOT NULL DEFAULT true,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Cấu hình chung của tenant: đúng một dòng (id = 1).
CREATE TABLE IF NOT EXISTS core_schema.calendar_settings (
  id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  default_reminder_minutes integer[] NOT NULL DEFAULT '{15}',
  everyone_can_book_rooms boolean NOT NULL DEFAULT true,
  day_start varchar(5) NOT NULL DEFAULT '07:00' CHECK (day_start ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  day_end varchar(5) NOT NULL DEFAULT '19:00' CHECK (day_end ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO core_schema.calendar_settings (id) VALUES (1) ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS core_schema.calendar_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title varchar(200) NOT NULL CHECK (char_length(btrim(title)) > 0),
  type_id uuid REFERENCES core_schema.calendar_event_types(id) ON DELETE SET NULL,
  all_day boolean NOT NULL DEFAULT false,
  -- Lần lặp đầu tiên; thời lượng mỗi lần lặp = end_at - start_at.
  start_at timestamptz NOT NULL,
  end_at timestamptz NOT NULL,
  mode varchar(8) NOT NULL DEFAULT 'OFFLINE' CHECK (mode IN ('OFFLINE', 'ONLINE')),
  online_url varchar(500),
  location varchar(300),
  description text,
  is_private boolean NOT NULL DEFAULT false,
  is_anonymous boolean NOT NULL DEFAULT false,
  room_id uuid REFERENCES core_schema.calendar_rooms(id) ON DELETE SET NULL,
  expected_attendees integer CHECK (expected_attendees IS NULL OR expected_attendees >= 0),
  -- { frequency, interval, byWeekday?, until?, count? } (CalendarRecurrence); NONE là lịch một lần.
  recurrence jsonb NOT NULL DEFAULT '{"frequency":"NONE","interval":1}'::jsonb,
  -- Kết thúc của lần lặp cuối (lịch một lần: bằng end_at). Luôn có giá trị để lọc theo khoảng.
  series_end_at timestamptz NOT NULL,
  -- Các lần lặp đã xoá riêng (thời điểm bắt đầu của lần lặp).
  exdates timestamptz[] NOT NULL DEFAULT '{}',
  reminder_minutes integer[] NOT NULL DEFAULT '{}',
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- Lịch đã huỷ giữ lại dòng (không xoá cứng) để thông báo cũ còn mở được và còn dấu vết.
  cancelled_at timestamptz,
  cancelled_by uuid,
  CONSTRAINT ck_calendar_events_time CHECK (end_at >= start_at AND series_end_at >= end_at)
);
CREATE INDEX IF NOT EXISTS idx_calendar_events_time
  ON core_schema.calendar_events(start_at, series_end_at) WHERE cancelled_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_calendar_events_creator
  ON core_schema.calendar_events(created_by, start_at) WHERE cancelled_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_calendar_events_room
  ON core_schema.calendar_events(room_id, start_at) WHERE cancelled_at IS NULL AND room_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS core_schema.calendar_event_attendees (
  event_id uuid NOT NULL REFERENCES core_schema.calendar_events(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES core_schema.users(id) ON DELETE CASCADE,
  role varchar(10) NOT NULL DEFAULT 'ATTENDEE' CHECK (role IN ('HOST', 'SUPPORT', 'ATTENDEE')),
  response varchar(10) NOT NULL DEFAULT 'PENDING' CHECK (response IN ('PENDING', 'ACCEPTED', 'DECLINED', 'TENTATIVE')),
  responded_at timestamptz,
  PRIMARY KEY (event_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_calendar_attendees_user
  ON core_schema.calendar_event_attendees(user_id, event_id);

CREATE TABLE IF NOT EXISTS core_schema.calendar_event_tools (
  event_id uuid NOT NULL REFERENCES core_schema.calendar_events(id) ON DELETE CASCADE,
  tool_id uuid NOT NULL REFERENCES core_schema.calendar_tools(id) ON DELETE CASCADE,
  PRIMARY KEY (event_id, tool_id)
);

-- Nhóm người tham gia lưu sẵn của cá nhân.
CREATE TABLE IF NOT EXISTS core_schema.calendar_attendee_groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id uuid NOT NULL REFERENCES core_schema.users(id) ON DELETE CASCADE,
  name varchar(120) NOT NULL CHECK (char_length(btrim(name)) > 0),
  user_ids uuid[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_calendar_attendee_groups_owner
  ON core_schema.calendar_attendee_groups(owner_user_id);

-- Dấu "đã nhắc" theo (lịch, lần lặp, người, số phút) để quét định kỳ không gửi nhắc hai lần.
CREATE TABLE IF NOT EXISTS core_schema.calendar_reminder_log (
  event_id uuid NOT NULL REFERENCES core_schema.calendar_events(id) ON DELETE CASCADE,
  occurrence_start timestamptz NOT NULL,
  user_id uuid NOT NULL,
  minutes integer NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (event_id, occurrence_start, user_id, minutes)
);
CREATE INDEX IF NOT EXISTS idx_calendar_reminder_log_occurrence
  ON core_schema.calendar_reminder_log(occurrence_start);
