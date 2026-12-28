-- 0078: SVN Connect theo mẫu khách hàng (đợt 23/12, phần W6): GỌI NHÓM với khách, LỊCH SỬ GỌI vào hồ sơ khách, HỌP ONLINE với khách (mẫu màn 13, 14).
-- * `call_settings` (một dòng): bật/tắt gọi nhóm, khách có được "Thêm người", số người tối đa, khách tự tạo cuộc họp, nhắc trước giờ họp, thẻ biên bản, ghi CRM.
--   Mọi hạn mức chỉnh ở Cài đặt Connect của công ty (không cứng trong mã; mặc định ở đây trùng `DEFAULT_CONNECT_CALL_SETTINGS`).
-- * `customer_call_prefs`: thiết bị mặc định của từng khách (micro, camera, loa ngoài, lọc ồn, đổ chuông) cho mục "📞 Cuộc gọi & họp online" ở Cài đặt của khách.
-- * `call_logs`: MỘT dòng cho mỗi cuộc gọi Connect đã kết thúc (worker ghi cùng giao dịch với thẻ cuộc gọi, idempotent theo `call_id`): chiều gọi, người tham gia,
--   thời lượng, kết quả. Nhân viên xem ở khối "Hồ sơ ERP" của khách; khách KHÔNG đọc bảng này.
-- * `meetings` + `meeting_sessions`: cuộc họp online gắn MỘT hội thoại (và đơn hàng của hội thoại nếu có). Phòng họp thật là cuộc họp bằng link của chat nội bộ
--   (`chat_schema.meetings`, `room_meeting_id`, không khoá ngoại để giữ lịch sử khi link cũ được dọn); mỗi lần phòng đóng là một phiên (biên bản).
-- Chỉ tạo bảng mới / cột có mặc định; chạy lại nhiều lần vẫn an toàn; api cũ không đọc các bảng này. api/worker mới tự bỏ qua khi bảng chưa có.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS connect_schema.call_settings (
  id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  group_calls_enabled boolean NOT NULL DEFAULT true,
  customer_add_people boolean NOT NULL DEFAULT true,
  group_call_max integer NOT NULL DEFAULT 8 CHECK (group_call_max BETWEEN 2 AND 50),
  customer_meetings_enabled boolean NOT NULL DEFAULT true,
  meeting_reminder_minutes integer NOT NULL DEFAULT 15 CHECK (meeting_reminder_minutes BETWEEN 0 AND 1440),
  meeting_max_schedule_days integer NOT NULL DEFAULT 30 CHECK (meeting_max_schedule_days BETWEEN 1 AND 30),
  meeting_default_minutes integer NOT NULL DEFAULT 60 CHECK (meeting_default_minutes BETWEEN 15 AND 480),
  meeting_summary_card boolean NOT NULL DEFAULT true,
  crm_activity_enabled boolean NOT NULL DEFAULT true,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE connect_schema.call_settings IS 'Cài đặt cuộc gọi nhóm và họp online với khách của công ty (một dòng, id = 1)';
INSERT INTO connect_schema.call_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS connect_schema.customer_call_prefs (
  customer_id uuid PRIMARY KEY REFERENCES connect_schema.customer_accounts(id) ON DELETE CASCADE,
  mic_on boolean NOT NULL DEFAULT true,
  camera_on boolean NOT NULL DEFAULT false,
  speaker_on boolean NOT NULL DEFAULT true,
  noise_suppression boolean NOT NULL DEFAULT true,
  ring_enabled boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE connect_schema.customer_call_prefs IS 'Thiết bị mặc định khi khách vào cuộc gọi/cuộc họp (Cài đặt của khách)';

CREATE TABLE IF NOT EXISTS connect_schema.call_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  call_id uuid NOT NULL,
  conversation_id uuid NOT NULL REFERENCES connect_schema.conversations(id) ON DELETE CASCADE,
  direction varchar(8) NOT NULL CHECK (direction IN ('inbound', 'outbound')),
  media varchar(8) NOT NULL CHECK (media IN ('audio', 'video')),
  is_group boolean NOT NULL DEFAULT false,
  outcome varchar(12) NOT NULL CHECK (outcome IN ('answered', 'missed', 'declined', 'busy', 'cancelled', 'failed')),
  initiator_type varchar(8) NOT NULL CHECK (initiator_type IN ('staff', 'customer')),
  initiator_id uuid NOT NULL,
  customer_ids uuid[] NOT NULL DEFAULT '{}',
  staff_ids uuid[] NOT NULL DEFAULT '{}',
  participants jsonb NOT NULL DEFAULT '[]'::jsonb,
  started_at timestamptz NOT NULL,
  answered_at timestamptz,
  ended_at timestamptz NOT NULL,
  duration_seconds integer NOT NULL DEFAULT 0 CHECK (duration_seconds >= 0),
  end_reason varchar(16) NOT NULL,
  message_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE connect_schema.call_logs IS 'Lịch sử cuộc gọi với khách (một dòng mỗi cuộc gọi đã kết thúc); chỉ nhân viên đọc';
COMMENT ON COLUMN connect_schema.call_logs.staff_ids IS 'Nhân viên đã gọi hoặc đã nghe (không gồm người chỉ được đổ chuông)';
CREATE UNIQUE INDEX IF NOT EXISTS call_logs_call_idx ON connect_schema.call_logs (call_id);
CREATE INDEX IF NOT EXISTS call_logs_conversation_idx ON connect_schema.call_logs (conversation_id, ended_at DESC);
CREATE INDEX IF NOT EXISTS call_logs_customers_idx ON connect_schema.call_logs USING gin (customer_ids);

CREATE TABLE IF NOT EXISTS connect_schema.meetings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_meeting_id uuid NOT NULL,
  conversation_id uuid NOT NULL REFERENCES connect_schema.conversations(id) ON DELETE CASCADE,
  crm_order_id uuid,
  title varchar(120) NOT NULL CHECK (length(btrim(title)) > 0),
  description varchar(1000),
  scheduled_at timestamptz NOT NULL,
  end_at timestamptz NOT NULL,
  created_by_type varchar(8) NOT NULL CHECK (created_by_type IN ('staff', 'customer')),
  created_by_id uuid NOT NULL,
  created_by_name varchar(80) NOT NULL,
  cancelled_at timestamptz,
  cancelled_by uuid,
  reminded_at timestamptz,
  sessions_count integer NOT NULL DEFAULT 0,
  last_session jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT connect_meetings_end_after_start CHECK (end_at > scheduled_at)
);
COMMENT ON TABLE connect_schema.meetings IS 'Cuộc họp online gắn hội thoại Connect; phòng họp = chat_schema.meetings (room_meeting_id)';
COMMENT ON COLUMN connect_schema.meetings.crm_order_id IS 'Đơn hàng CRM của hội thoại lúc tạo cuộc họp (biên bản gắn vào đơn)';
CREATE UNIQUE INDEX IF NOT EXISTS connect_meetings_room_idx ON connect_schema.meetings (room_meeting_id);
CREATE INDEX IF NOT EXISTS connect_meetings_conversation_idx ON connect_schema.meetings (conversation_id, scheduled_at DESC);
-- Bộ quét nhắc giờ họp chỉ đọc cuộc họp chưa huỷ, chưa nhắc.
CREATE INDEX IF NOT EXISTS connect_meetings_remind_idx ON connect_schema.meetings (scheduled_at) WHERE cancelled_at IS NULL AND reminded_at IS NULL;

CREATE TABLE IF NOT EXISTS connect_schema.meeting_sessions (
  meeting_id uuid NOT NULL REFERENCES connect_schema.meetings(id) ON DELETE CASCADE,
  call_id uuid NOT NULL,
  started_at timestamptz NOT NULL,
  ended_at timestamptz NOT NULL,
  attendees jsonb NOT NULL DEFAULT '[]'::jsonb,
  minutes varchar(4000),
  recording_url varchar(1000),
  message_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pk_connect_meeting_sessions PRIMARY KEY (meeting_id, call_id)
);
COMMENT ON TABLE connect_schema.meeting_sessions IS 'Một phiên họp (phòng mở → đóng) của cuộc họp Connect: người tham gia, biên bản, link ghi hình do nhân viên dán';
