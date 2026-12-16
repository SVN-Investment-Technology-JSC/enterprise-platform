-- 0056: chat nội bộ của core — quản lý nhóm kiểu Zalo ("Thông tin hội thoại").
-- * Vai trò `deputy` (phó nhóm) bên cạnh `owner` (trưởng nhóm) và `member`.
-- * Cột `group_settings` (jsonb, tuỳ chọn) của nhóm: membersEditInfo / membersPin / membersPost / joinApproval; thiếu khoá thì mặc định
--   (thành viên được đổi tên-ảnh, ghim, gửi tin; không cần duyệt thành viên mới).
-- * `invite_token`: liên kết mời tham gia nhóm; null là chưa bật liên kết.
-- * Bảng: yêu cầu vào nhóm chờ duyệt, ghi chú nhóm, bình chọn (kèm lựa chọn và phiếu).
-- Chỉ thêm (và nới ràng buộc vai trò), chạy lại nhiều lần vẫn an toàn. Bản app cũ không đọc các cột/bảng này; bản app mới chịu được
-- khi chưa chạy migration (đọc ra rỗng/mặc định, ghi trả 503 kèm thông báo).
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

-- Nới ràng buộc vai trò để có 'deputy' (ràng buộc cũ được đặt tên tự động, tìm theo nội dung).
DO $$
DECLARE
  constraint_name text;
BEGIN
  FOR constraint_name IN
    SELECT con.conname
      FROM pg_constraint con
     WHERE con.conrelid = 'chat_schema.members'::regclass
       AND con.contype = 'c'
       AND pg_get_constraintdef(con.oid) LIKE '%role%'
       AND pg_get_constraintdef(con.oid) NOT LIKE '%deputy%'
  LOOP
    EXECUTE format('ALTER TABLE chat_schema.members DROP CONSTRAINT %I', constraint_name);
  END LOOP;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'chat_schema.members'::regclass AND conname = 'ck_chat_members_role'
  ) THEN
    ALTER TABLE chat_schema.members
      ADD CONSTRAINT ck_chat_members_role CHECK (role IN ('owner', 'deputy', 'member'));
  END IF;
END $$;

ALTER TABLE chat_schema.conversations
  ADD COLUMN IF NOT EXISTS group_settings jsonb,
  ADD COLUMN IF NOT EXISTS invite_token varchar(48);
CREATE UNIQUE INDEX IF NOT EXISTS uq_chat_conversations_invite_token
  ON chat_schema.conversations (invite_token) WHERE invite_token IS NOT NULL;

-- Người xin vào nhóm đang chờ trưởng/phó nhóm duyệt (nhóm bật "Chế độ phê duyệt thành viên mới").
CREATE TABLE IF NOT EXISTS chat_schema.join_requests (
  conversation_id uuid NOT NULL REFERENCES chat_schema.conversations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES core_schema.users(id) ON DELETE CASCADE,
  -- Người thêm hộ (thành viên thường thêm người khác); trùng `user_id` là tự xin qua liên kết.
  requested_by uuid NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (conversation_id, user_id)
);

-- Ghi chú nhóm.
CREATE TABLE IF NOT EXISTS chat_schema.group_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES chat_schema.conversations(id) ON DELETE CASCADE,
  title varchar(120) NOT NULL DEFAULT '',
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 5000),
  pinned_at timestamptz,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_chat_group_notes_conversation
  ON chat_schema.group_notes (conversation_id, (pinned_at IS NULL), pinned_at DESC, updated_at DESC);

-- Bình chọn nhóm.
CREATE TABLE IF NOT EXISTS chat_schema.polls (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES chat_schema.conversations(id) ON DELETE CASCADE,
  question varchar(200) NOT NULL CHECK (char_length(btrim(question)) > 0),
  multiple boolean NOT NULL DEFAULT false,
  allow_add_options boolean NOT NULL DEFAULT false,
  anonymous boolean NOT NULL DEFAULT false,
  ends_at timestamptz,
  closed_at timestamptz,
  closed_by uuid,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_chat_polls_conversation ON chat_schema.polls (conversation_id, created_at DESC);

CREATE TABLE IF NOT EXISTS chat_schema.poll_options (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  poll_id uuid NOT NULL REFERENCES chat_schema.polls(id) ON DELETE CASCADE,
  label varchar(200) NOT NULL CHECK (char_length(btrim(label)) > 0),
  position integer NOT NULL DEFAULT 0,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_chat_poll_options_poll ON chat_schema.poll_options (poll_id, position, created_at);

CREATE TABLE IF NOT EXISTS chat_schema.poll_votes (
  option_id uuid NOT NULL REFERENCES chat_schema.poll_options(id) ON DELETE CASCADE,
  poll_id uuid NOT NULL REFERENCES chat_schema.polls(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  voted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (option_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_chat_poll_votes_poll_user ON chat_schema.poll_votes (poll_id, user_id);
