-- SVN Connect: hội thoại giữa nhân viên và khách (direct: một khách với doanh nghiệp; group: nhóm có cả nhân viên và khách), thành viên,
-- tin nhắn, tệp, trạng thái đã đọc.
-- * participants: participant_type 'staff' | 'customer', participant_id KHÔNG có khoá ngoại cứng (nhân viên nằm ở core_schema.users,
--   khách ở connect_schema.customer_accounts); luật "ai là ai" do dịch vụ kiểm. Không đụng chat_schema (chat nội bộ).
-- * messages.seq tăng dần toàn bảng để phân trang và đánh dấu đã đọc; client_msg_id chống gửi trùng.
-- * attachments: khoá object dưới tenants/<tenantId>/connect/...; scan_status 'not_scanned' cho tới khi có hạ tầng quét virus.
-- Chỉ thêm bảng mới, chạy lại nhiều lần vẫn an toàn.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS connect_schema.conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind varchar(8) NOT NULL CHECK (kind IN ('direct', 'group')),
  title varchar(120),
  customer_id uuid REFERENCES connect_schema.customer_accounts(id) ON DELETE CASCADE,
  status varchar(16) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'pending', 'resolved')),
  assigned_user_id uuid,
  -- Hội thoại 1-1 RIÊNG giữa một nhân viên và khách (nhắn riêng từ nhóm / theo quyền connect.customer.message): chỉ nhân viên đó và khách thấy, KHÔNG đụng tới hội thoại chính của người phụ trách. NULL = hội thoại chính của khách.
  peer_staff_id uuid,
  created_by_type varchar(8) NOT NULL DEFAULT 'staff' CHECK (created_by_type IN ('staff', 'customer', 'system')),
  created_by uuid,
  last_message_at timestamptz,
  last_message_preview varchar(200),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'direct' AND customer_id IS NOT NULL) OR (kind = 'group'))
);
-- Mỗi khách có đúng một hội thoại direct CHÍNH, và tối đa một hội thoại riêng với mỗi nhân viên.
CREATE UNIQUE INDEX IF NOT EXISTS conversations_one_direct_per_customer_idx ON connect_schema.conversations(customer_id) WHERE kind = 'direct' AND peer_staff_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS conversations_private_dm_idx ON connect_schema.conversations(customer_id, peer_staff_id) WHERE kind = 'direct' AND peer_staff_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS conversations_last_message_idx ON connect_schema.conversations(last_message_at DESC NULLS LAST);
CREATE INDEX IF NOT EXISTS conversations_assigned_idx ON connect_schema.conversations(assigned_user_id) WHERE assigned_user_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS connect_schema.participants (
  conversation_id uuid NOT NULL REFERENCES connect_schema.conversations(id) ON DELETE CASCADE,
  participant_type varchar(8) NOT NULL CHECK (participant_type IN ('staff', 'customer')),
  participant_id uuid NOT NULL,
  role varchar(8) NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'member')),
  joined_at timestamptz NOT NULL DEFAULT now(),
  left_at timestamptz,
  PRIMARY KEY (conversation_id, participant_type, participant_id)
);
CREATE INDEX IF NOT EXISTS participants_member_idx ON connect_schema.participants(participant_type, participant_id) WHERE left_at IS NULL;

CREATE TABLE IF NOT EXISTS connect_schema.messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq bigint GENERATED ALWAYS AS IDENTITY,
  conversation_id uuid NOT NULL REFERENCES connect_schema.conversations(id) ON DELETE CASCADE,
  sender_type varchar(8) NOT NULL CHECK (sender_type IN ('staff', 'customer', 'system')),
  sender_id uuid,
  sender_name varchar(80) NOT NULL DEFAULT '',
  body text NOT NULL DEFAULT '' CHECK (char_length(body) <= 4000),
  client_msg_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS messages_seq_idx ON connect_schema.messages(seq);
CREATE INDEX IF NOT EXISTS messages_conversation_idx ON connect_schema.messages(conversation_id, seq DESC);
CREATE UNIQUE INDEX IF NOT EXISTS messages_client_msg_idx ON connect_schema.messages(conversation_id, sender_type, sender_id, client_msg_id) WHERE client_msg_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS connect_schema.attachments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES connect_schema.conversations(id) ON DELETE CASCADE,
  message_id uuid REFERENCES connect_schema.messages(id) ON DELETE CASCADE,
  uploaded_by_type varchar(8) NOT NULL CHECK (uploaded_by_type IN ('staff', 'customer')),
  uploaded_by uuid NOT NULL,
  file_name varchar(200) NOT NULL,
  content_type varchar(120) NOT NULL,
  size_bytes bigint NOT NULL CHECK (size_bytes > 0),
  storage_key text NOT NULL,
  is_image boolean NOT NULL DEFAULT false,
  completed boolean NOT NULL DEFAULT false,
  scan_status varchar(16) NOT NULL DEFAULT 'not_scanned' CHECK (scan_status IN ('not_scanned', 'clean', 'infected', 'error')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS attachments_message_idx ON connect_schema.attachments(message_id);
CREATE INDEX IF NOT EXISTS attachments_conversation_idx ON connect_schema.attachments(conversation_id);

CREATE TABLE IF NOT EXISTS connect_schema.reads (
  conversation_id uuid NOT NULL REFERENCES connect_schema.conversations(id) ON DELETE CASCADE,
  participant_type varchar(8) NOT NULL CHECK (participant_type IN ('staff', 'customer')),
  participant_id uuid NOT NULL,
  last_read_seq bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (conversation_id, participant_type, participant_id)
);
