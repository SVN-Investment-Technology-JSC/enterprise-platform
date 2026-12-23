-- 0075: SVN Connect theo mẫu khách hàng — phần W3: KHÁCH mời đồng nghiệp (màn 5), khách tạo nhóm (màn 6), lưu vết người mời / cây người mời (màn 20, 24),
-- xem trước lời mời nhóm (màn 21), sự kiện trong nhóm (màn 22–23).
-- * Lời mời: loại mới 'colleague' (khách mời người cùng công ty); `created_by_type` cho biết người tạo là nhân viên hay khách (`created_by` khi đó là mã tài khoản khách);
--   `requires_approval` = "Duyệt trước khi vào" của lời mời (lời mời đồng nghiệp, link nhóm). Lượt dùng ghi thêm lối vào (`invitation_redemptions.via`: qr | link | code).
-- * Lưu vết trong nhóm: `participants.invited_by_type/invited_by_id/invited_via/invitation_id` (ai mời, qua đâu); yêu cầu vào nhóm cũng giữ người mời.
-- * `colleague_requests`: mỗi người vào bằng lời mời đồng nghiệp một dòng (chờ duyệt / đã duyệt / từ chối), kèm quyền cổng và khách hàng CRM thừa hưởng từ người mời.
-- * `member_reports`: "Báo cáo spam" trong nhóm, kèm chuỗi người mời truy ngược lúc báo cáo.
-- * Sự kiện nhóm: `group_events` (+ RSVP, đánh dấu đã góp quà — KHÔNG xử lý tiền, nhật ký nhắc đã gửi để worker không nhắc trùng).
-- * `conversations.archived_at`: nhóm gắn đơn được lưu trữ khi đơn đóng. `settings.invite_group_settings`: cấu hình theo công ty (jsonb, thiếu khoá = mặc định trong code).
-- Chỉ thêm cột có thể rỗng/có mặc định và bảng mới; chạy lại nhiều lần vẫn an toàn; api cũ không đọc các cột mới. Không gán quyền cho ai.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE connect_schema.customer_invitations ADD COLUMN IF NOT EXISTS created_by_type varchar(16) NOT NULL DEFAULT 'staff';
ALTER TABLE connect_schema.customer_invitations ADD COLUMN IF NOT EXISTS requires_approval boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN connect_schema.customer_invitations.created_by_type IS 'Người tạo lời mời: staff (created_by = core_schema.users.id) | customer (created_by = customer_accounts.id)';
COMMENT ON COLUMN connect_schema.customer_invitations.requires_approval IS 'Người vào bằng lời mời này phải được duyệt (người mời / trưởng phó nhóm / nhân viên)';
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'customer_invitations_created_by_type_check' AND conrelid = 'connect_schema.customer_invitations'::regclass) THEN
    ALTER TABLE connect_schema.customer_invitations ADD CONSTRAINT customer_invitations_created_by_type_check CHECK (created_by_type IN ('staff', 'customer'));
  END IF;
  -- Loại lời mời: thêm 'colleague'. Giữ sẵn chỗ cho loại của vùng Cá nhân (phần W7) để migration nào chạy trước cũng không làm mất loại của nhau.
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'customer_invitations_kind_check' AND conrelid = 'connect_schema.customer_invitations'::regclass
       AND pg_get_constraintdef(oid) LIKE '%colleague%'
  ) THEN
    ALTER TABLE connect_schema.customer_invitations DROP CONSTRAINT IF EXISTS customer_invitations_kind_check;
    ALTER TABLE connect_schema.customer_invitations ADD CONSTRAINT customer_invitations_kind_check CHECK (kind IN ('tenant', 'group', 'colleague', 'personal_group', 'friend'));
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS customer_invitations_creator_idx ON connect_schema.customer_invitations(created_by_type, created_by) WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS customer_invitations_group_idx ON connect_schema.customer_invitations(group_conversation_id) WHERE group_conversation_id IS NOT NULL;

ALTER TABLE connect_schema.invitation_redemptions ADD COLUMN IF NOT EXISTS via varchar(12);
COMMENT ON COLUMN connect_schema.invitation_redemptions.via IS 'Lối vào: qr | link | code (null = trước 0075)';
CREATE INDEX IF NOT EXISTS invitation_redemptions_account_idx ON connect_schema.invitation_redemptions(account_id);

ALTER TABLE connect_schema.participants ADD COLUMN IF NOT EXISTS invited_by_type varchar(16);
ALTER TABLE connect_schema.participants ADD COLUMN IF NOT EXISTS invited_by_id uuid;
ALTER TABLE connect_schema.participants ADD COLUMN IF NOT EXISTS invited_via varchar(12);
ALTER TABLE connect_schema.participants ADD COLUMN IF NOT EXISTS invitation_id uuid;
COMMENT ON COLUMN connect_schema.participants.invited_by_type IS 'Ai đưa thành viên vào nhóm: staff | customer | company_link (null = chưa lưu vết)';
COMMENT ON COLUMN connect_schema.participants.invited_via IS 'qr | link | code | staff_added | added';
CREATE INDEX IF NOT EXISTS participants_invited_by_idx ON connect_schema.participants(conversation_id, invited_by_id) WHERE invited_by_id IS NOT NULL;

ALTER TABLE connect_schema.group_join_requests ADD COLUMN IF NOT EXISTS invitation_id uuid;
ALTER TABLE connect_schema.group_join_requests ADD COLUMN IF NOT EXISTS invited_by_type varchar(16);
ALTER TABLE connect_schema.group_join_requests ADD COLUMN IF NOT EXISTS invited_by_id uuid;
ALTER TABLE connect_schema.group_join_requests ADD COLUMN IF NOT EXISTS invited_via varchar(12);

ALTER TABLE connect_schema.conversations ADD COLUMN IF NOT EXISTS archived_at timestamptz;
COMMENT ON COLUMN connect_schema.conversations.archived_at IS 'Nhóm đã lưu trữ (đơn gắn với nhóm đã đóng): chỉ còn xem lại';

ALTER TABLE connect_schema.settings ADD COLUMN IF NOT EXISTS invite_group_settings jsonb NOT NULL DEFAULT '{}'::jsonb;
COMMENT ON COLUMN connect_schema.settings.invite_group_settings IS 'Cấu hình mời đồng nghiệp / nhóm do khách tạo / link nhóm / sự kiện (ConnectInviteGroupSettings); thiếu khoá = mặc định';

CREATE TABLE IF NOT EXISTS connect_schema.colleague_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invitation_id uuid NOT NULL REFERENCES connect_schema.customer_invitations(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES connect_schema.customer_accounts(id) ON DELETE CASCADE,
  inviter_type varchar(16) NOT NULL CHECK (inviter_type IN ('staff', 'customer')),
  inviter_id uuid NOT NULL,
  via varchar(12) NOT NULL DEFAULT 'link',
  permissions text[] NOT NULL DEFAULT ARRAY['chat']::text[],
  crm_customer_id uuid,
  status varchar(12) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  decided_by_type varchar(16),
  decided_by_id uuid,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id)
);
CREATE INDEX IF NOT EXISTS colleague_requests_inviter_idx ON connect_schema.colleague_requests(inviter_type, inviter_id, status);

CREATE TABLE IF NOT EXISTS connect_schema.member_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES connect_schema.conversations(id) ON DELETE CASCADE,
  reported_type varchar(8) NOT NULL CHECK (reported_type IN ('staff', 'customer')),
  reported_id uuid NOT NULL,
  reporter_type varchar(8) NOT NULL CHECK (reporter_type IN ('staff', 'customer')),
  reporter_id uuid NOT NULL,
  reason varchar(500) NOT NULL DEFAULT '',
  inviter_chain jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);
CREATE INDEX IF NOT EXISTS member_reports_conversation_idx ON connect_schema.member_reports(conversation_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS member_reports_open_idx ON connect_schema.member_reports(conversation_id, reported_id, reporter_id) WHERE resolved_at IS NULL;

CREATE TABLE IF NOT EXISTS connect_schema.group_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES connect_schema.conversations(id) ON DELETE CASCADE,
  type varchar(16) NOT NULL DEFAULT 'other' CHECK (type IN ('birthday', 'meetup', 'party', 'travel', 'other')),
  title varchar(160) NOT NULL,
  -- Ngày (giờ Việt Nam) và nhãn giờ tự do ("Buổi sáng – 08:30"); `starts_at` là giờ bắt đầu lần đầu đã tính từ hai trường này.
  event_date date NOT NULL,
  time_label varchar(60),
  starts_at timestamptz NOT NULL,
  -- Lần diễn ra kế tiếp (lặp hàng năm thì worker dời sang năm sau khi đã qua); null = đã qua và không lặp.
  next_at timestamptz,
  place varchar(200),
  repeat_yearly boolean NOT NULL DEFAULT false,
  rsvp_enabled boolean NOT NULL DEFAULT true,
  reminder_minutes integer[] NOT NULL DEFAULT '{}'::integer[],
  contribution_enabled boolean NOT NULL DEFAULT false,
  contribution_note varchar(200),
  message_id uuid,
  created_by_type varchar(8) NOT NULL CHECK (created_by_type IN ('staff', 'customer')),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  cancelled_at timestamptz
);
CREATE INDEX IF NOT EXISTS group_events_conversation_idx ON connect_schema.group_events(conversation_id, starts_at) WHERE cancelled_at IS NULL;
CREATE INDEX IF NOT EXISTS group_events_next_idx ON connect_schema.group_events(next_at) WHERE cancelled_at IS NULL AND next_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS connect_schema.group_event_rsvps (
  event_id uuid NOT NULL REFERENCES connect_schema.group_events(id) ON DELETE CASCADE,
  participant_type varchar(8) NOT NULL CHECK (participant_type IN ('staff', 'customer')),
  participant_id uuid NOT NULL,
  response varchar(8) NOT NULL CHECK (response IN ('yes', 'maybe', 'no')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (event_id, participant_type, participant_id)
);

CREATE TABLE IF NOT EXISTS connect_schema.group_event_contributions (
  event_id uuid NOT NULL REFERENCES connect_schema.group_events(id) ON DELETE CASCADE,
  participant_type varchar(8) NOT NULL CHECK (participant_type IN ('staff', 'customer')),
  participant_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (event_id, participant_type, participant_id)
);

CREATE TABLE IF NOT EXISTS connect_schema.group_event_reminders_sent (
  event_id uuid NOT NULL REFERENCES connect_schema.group_events(id) ON DELETE CASCADE,
  occurrence_at timestamptz NOT NULL,
  offset_minutes integer NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (event_id, occurrence_at, offset_minutes)
);
