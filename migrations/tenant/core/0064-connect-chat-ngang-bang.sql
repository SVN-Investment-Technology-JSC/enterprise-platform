-- SVN Connect: bổ sung cho hội thoại với khách các chức năng NGANG BẰNG chat nội bộ (docs/svn-connect-parity.md): trả lời, sửa, thu hồi, nhắc tên,
-- cảm xúc, ghim tin, tuỳ chọn hội thoại theo từng người (ghim, tắt thông báo, ẩn, chưa đọc, xoá phía mình), vai trò nhóm trưởng/phó/thành viên, thiết lập nhóm,
-- yêu cầu duyệt vào nhóm (liên kết mời nhóm dùng bảng customer_invitations kind 'group'), ghi chú nhóm, bình chọn, mốc đã nhận.
-- * Mọi cột người/thành viên là (participant_type, participant_id) KHÔNG có khoá ngoại cứng tới core_schema.users (nhân viên hay khách đều là UUID).
-- * Chỉ thêm cột/bảng mới và nới CHECK; chạy lại nhiều lần vẫn an toàn; app cũ không đọc các cột mới.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE connect_schema.messages
  ADD COLUMN IF NOT EXISTS kind varchar(8) NOT NULL DEFAULT 'text',
  ADD COLUMN IF NOT EXISTS reply_to_id uuid,
  ADD COLUMN IF NOT EXISTS mentions uuid[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS system_event jsonb,
  ADD COLUMN IF NOT EXISTS edited_at timestamptz,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now(),
  -- Nhãn dán (id trong CHAT_STICKERS, `body` là chữ dự phòng) và vị trí tĩnh ({lat,lng,accuracy,label}); tin vẫn là kind='text'.
  ADD COLUMN IF NOT EXISTS sticker_id text,
  ADD COLUMN IF NOT EXISTS location_meta jsonb;
DO $$ BEGIN
  ALTER TABLE connect_schema.messages ADD CONSTRAINT messages_kind_check CHECK (kind IN ('text', 'system'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE INDEX IF NOT EXISTS messages_reply_idx ON connect_schema.messages(reply_to_id) WHERE reply_to_id IS NOT NULL;
-- Tin `system` (thêm/bớt thành viên, đổi tên nhóm...) không có người gửi nhân viên/khách.
ALTER TABLE connect_schema.messages DROP CONSTRAINT IF EXISTS messages_body_check;
ALTER TABLE connect_schema.messages ADD CONSTRAINT messages_body_check CHECK (char_length(body) <= 5000);

ALTER TABLE connect_schema.participants DROP CONSTRAINT IF EXISTS participants_role_check;
ALTER TABLE connect_schema.participants ADD CONSTRAINT participants_role_check CHECK (role IN ('owner', 'deputy', 'member'));

ALTER TABLE connect_schema.reads
  ADD COLUMN IF NOT EXISTS last_delivered_seq bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS delivered_at timestamptz;

ALTER TABLE connect_schema.conversations
  ADD COLUMN IF NOT EXISTS group_settings jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS avatar_version integer,
  ADD COLUMN IF NOT EXISTS avatar_attachment_id uuid,
  ADD COLUMN IF NOT EXISTS dissolved_at timestamptz;

CREATE TABLE IF NOT EXISTS connect_schema.message_reactions (
  message_id uuid NOT NULL REFERENCES connect_schema.messages(id) ON DELETE CASCADE,
  participant_type varchar(8) NOT NULL CHECK (participant_type IN ('staff', 'customer')),
  participant_id uuid NOT NULL,
  reaction varchar(12) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (message_id, participant_type, participant_id)
);

CREATE TABLE IF NOT EXISTS connect_schema.pinned_messages (
  conversation_id uuid NOT NULL REFERENCES connect_schema.conversations(id) ON DELETE CASCADE,
  message_id uuid NOT NULL REFERENCES connect_schema.messages(id) ON DELETE CASCADE,
  pinned_by_type varchar(8) NOT NULL CHECK (pinned_by_type IN ('staff', 'customer')),
  pinned_by uuid NOT NULL,
  pinned_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (conversation_id, message_id)
);

CREATE TABLE IF NOT EXISTS connect_schema.conversation_prefs (
  conversation_id uuid NOT NULL REFERENCES connect_schema.conversations(id) ON DELETE CASCADE,
  participant_type varchar(8) NOT NULL CHECK (participant_type IN ('staff', 'customer')),
  participant_id uuid NOT NULL,
  muted boolean NOT NULL DEFAULT false,
  muted_until timestamptz,
  pinned_at timestamptz,
  hidden_at timestamptz,
  marked_unread boolean NOT NULL DEFAULT false,
  cleared_seq bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (conversation_id, participant_type, participant_id)
);

CREATE TABLE IF NOT EXISTS connect_schema.group_join_requests (
  conversation_id uuid NOT NULL REFERENCES connect_schema.conversations(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL REFERENCES connect_schema.customer_accounts(id) ON DELETE CASCADE,
  requested_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (conversation_id, customer_id)
);

CREATE TABLE IF NOT EXISTS connect_schema.group_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES connect_schema.conversations(id) ON DELETE CASCADE,
  title varchar(120) NOT NULL,
  body text NOT NULL DEFAULT '' CHECK (char_length(body) <= 5000),
  pinned boolean NOT NULL DEFAULT false,
  created_by_type varchar(8) NOT NULL,
  created_by uuid NOT NULL,
  updated_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS group_notes_conversation_idx ON connect_schema.group_notes(conversation_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS connect_schema.polls (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES connect_schema.conversations(id) ON DELETE CASCADE,
  question varchar(200) NOT NULL,
  multiple boolean NOT NULL DEFAULT false,
  allow_add_options boolean NOT NULL DEFAULT false,
  anonymous boolean NOT NULL DEFAULT false,
  ends_at timestamptz,
  closed_at timestamptz,
  created_by_type varchar(8) NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS polls_conversation_idx ON connect_schema.polls(conversation_id, created_at DESC);

CREATE TABLE IF NOT EXISTS connect_schema.poll_options (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  poll_id uuid NOT NULL REFERENCES connect_schema.polls(id) ON DELETE CASCADE,
  label varchar(200) NOT NULL,
  position integer NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS poll_options_poll_idx ON connect_schema.poll_options(poll_id, position);

CREATE TABLE IF NOT EXISTS connect_schema.poll_votes (
  option_id uuid NOT NULL REFERENCES connect_schema.poll_options(id) ON DELETE CASCADE,
  poll_id uuid NOT NULL REFERENCES connect_schema.polls(id) ON DELETE CASCADE,
  participant_type varchar(8) NOT NULL CHECK (participant_type IN ('staff', 'customer')),
  participant_id uuid NOT NULL,
  voted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (option_id, participant_type, participant_id)
);
CREATE INDEX IF NOT EXISTS poll_votes_poll_idx ON connect_schema.poll_votes(poll_id, participant_type, participant_id);
