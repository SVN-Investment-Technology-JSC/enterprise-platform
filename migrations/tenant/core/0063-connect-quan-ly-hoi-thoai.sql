-- SVN Connect: phần quản lý hội thoại dành riêng cho NHÂN VIÊN: lịch sử phân công, nhãn, ghi chú nội bộ, nhật ký (audit).
-- * internal_notes là bảng RIÊNG và KHÔNG BAO GIỜ được trả cho khách (không có trường nào tương ứng trong DTO của khách).
-- * audit_logs ghi thao tác quản trị: lời mời, thành viên nhóm, phân công, trạng thái, đăng nhập khách bị từ chối...
-- Chỉ thêm bảng mới, chạy lại nhiều lần vẫn an toàn.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS connect_schema.assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES connect_schema.conversations(id) ON DELETE CASCADE,
  from_user_id uuid,
  to_user_id uuid,
  by_user_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS assignments_conversation_idx ON connect_schema.assignments(conversation_id, created_at DESC);

CREATE TABLE IF NOT EXISTS connect_schema.labels (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name varchar(40) NOT NULL,
  color varchar(9) NOT NULL DEFAULT '#64748b',
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS labels_name_idx ON connect_schema.labels(lower(name));

CREATE TABLE IF NOT EXISTS connect_schema.conversation_labels (
  conversation_id uuid NOT NULL REFERENCES connect_schema.conversations(id) ON DELETE CASCADE,
  label_id uuid NOT NULL REFERENCES connect_schema.labels(id) ON DELETE CASCADE,
  PRIMARY KEY (conversation_id, label_id)
);

CREATE TABLE IF NOT EXISTS connect_schema.internal_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES connect_schema.conversations(id) ON DELETE CASCADE,
  author_user_id uuid NOT NULL,
  author_name varchar(80) NOT NULL DEFAULT '',
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 4000),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS internal_notes_conversation_idx ON connect_schema.internal_notes(conversation_id, created_at DESC);

CREATE TABLE IF NOT EXISTS connect_schema.audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_type varchar(8) NOT NULL CHECK (actor_type IN ('staff', 'customer', 'system')),
  actor_id uuid,
  action varchar(60) NOT NULL,
  target_type varchar(30),
  target_id uuid,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_logs_created_idx ON connect_schema.audit_logs(created_at DESC);
