-- Mail mở rộng (đợt 2026-12-15, sau khi 0057 đã áp): nhiều chữ ký mỗi hộp, mẫu thư, luật tự động, trả lời tự động phía ERP, nhóm người nhận,
-- thư hẹn giờ và liên kết thư với nghiệp vụ. ERP vẫn KHÔNG lưu thư; riêng thư HẸN GIỜ giữ nội dung và tệp tạm trong DB tới lúc gửi rồi xoá.
-- Chỉ thêm cột/bảng mới, chạy lại nhiều lần vẫn an toàn. Bản app mới chịu được tenant mới chạy tới 0057 (các tính năng mở rộng báo chưa sẵn sàng,
-- Mail cơ bản vẫn chạy); bản app cũ không đọc các bảng/cột này. Không gán quyền cho ai.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

-- Trả lời tự động vắng mặt phía ERP (chỉ gửi khi worker quét thư mới) và tuỳ chọn thông báo của từng hộp.
ALTER TABLE core_schema.mail_accounts
  ADD COLUMN IF NOT EXISTS vacation_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS vacation_subject varchar(300) NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS vacation_body text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS vacation_from timestamptz,
  ADD COLUMN IF NOT EXISTS vacation_until timestamptz,
  ADD COLUMN IF NOT EXISTS vacation_since_uid integer;

-- Mỗi người gửi chỉ được trả lời tự động một lần trong N ngày (chống vòng lặp và gửi lặp).
CREATE TABLE IF NOT EXISTS core_schema.mail_auto_replied (
  account_id uuid NOT NULL REFERENCES core_schema.mail_accounts(id) ON DELETE CASCADE,
  address varchar(254) NOT NULL,
  replied_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, address)
);

-- Nhiều chữ ký mỗi hộp; mặc định cho thư mới và cho thư trả lời/chuyển tiếp riêng.
CREATE TABLE IF NOT EXISTS core_schema.mail_signatures (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES core_schema.mail_accounts(id) ON DELETE CASCADE,
  name varchar(100) NOT NULL,
  html text NOT NULL DEFAULT '',
  default_new boolean NOT NULL DEFAULT false,
  default_reply boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mail_signatures_account_idx ON core_schema.mail_signatures (account_id);

-- Mẫu thư / phản hồi nhanh của từng người.
CREATE TABLE IF NOT EXISTS core_schema.mail_templates (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES core_schema.users(id) ON DELETE CASCADE,
  name varchar(100) NOT NULL,
  subject varchar(300) NOT NULL DEFAULT '',
  html text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mail_templates_user_idx ON core_schema.mail_templates (user_id);

-- Luật tự động (phía ERP, áp khi worker quét thư mới và khi người dùng bấm "Chạy luật trên thư hiện có"); chặn người gửi là luật chuyển vào Thư rác.
CREATE TABLE IF NOT EXISTS core_schema.mail_rules (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES core_schema.mail_accounts(id) ON DELETE CASCADE,
  name varchar(100) NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  conditions jsonb NOT NULL DEFAULT '{}'::jsonb,
  actions jsonb NOT NULL DEFAULT '{}'::jsonb,
  stop_processing boolean NOT NULL DEFAULT false,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mail_rules_account_idx ON core_schema.mail_rules (account_id, sort_order);
-- Mốc UID đã xử lý luật của từng hộp (worker chỉ áp luật cho thư mới hơn mốc).
ALTER TABLE core_schema.mail_accounts ADD COLUMN IF NOT EXISTS rules_uid_next integer;

-- Nhóm người nhận cá nhân.
CREATE TABLE IF NOT EXISTS core_schema.mail_contact_groups (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES core_schema.users(id) ON DELETE CASCADE,
  name varchar(100) NOT NULL,
  addresses jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mail_contact_groups_user_idx ON core_schema.mail_contact_groups (user_id);

-- Thư hẹn giờ: nội dung (payload) và tệp giữ tới lúc gửi rồi xoá; worker gửi đúng giờ, không phụ thuộc trình duyệt.
CREATE TABLE IF NOT EXISTS core_schema.mail_scheduled (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES core_schema.mail_accounts(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES core_schema.users(id) ON DELETE CASCADE,
  send_at timestamptz NOT NULL,
  payload jsonb NOT NULL,
  status varchar(12) NOT NULL DEFAULT 'pending',
  attempts integer NOT NULL DEFAULT 0,
  last_error varchar(500) NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mail_scheduled_status CHECK (status IN ('pending', 'sending', 'failed'))
);
CREATE INDEX IF NOT EXISTS mail_scheduled_due_idx ON core_schema.mail_scheduled (send_at) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS mail_scheduled_user_idx ON core_schema.mail_scheduled (user_id);
CREATE TABLE IF NOT EXISTS core_schema.mail_scheduled_files (
  id uuid PRIMARY KEY,
  scheduled_id uuid NOT NULL REFERENCES core_schema.mail_scheduled(id) ON DELETE CASCADE,
  filename varchar(200) NOT NULL,
  content_type varchar(150) NOT NULL DEFAULT 'application/octet-stream',
  content bytea NOT NULL
);
CREATE INDEX IF NOT EXISTS mail_scheduled_files_idx ON core_schema.mail_scheduled_files (scheduled_id);

-- Gắn thư với nghiệp vụ ERP (khách hàng, cơ hội, báo giá, công việc). Chỉ lưu tham chiếu thư (Message-ID, hộp thư, thư mục, tiêu đề, người gửi, ngày) để mở lại và hiện ở hồ sơ; không lưu nội dung.
CREATE TABLE IF NOT EXISTS core_schema.mail_links (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES core_schema.mail_accounts(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES core_schema.users(id) ON DELETE CASCADE,
  entity_type varchar(20) NOT NULL,
  entity_id uuid NOT NULL,
  message_id varchar(500) NOT NULL,
  folder varchar(500) NOT NULL,
  uid integer NOT NULL,
  subject varchar(500) NOT NULL DEFAULT '',
  from_address varchar(254) NOT NULL DEFAULT '',
  from_name varchar(200) NOT NULL DEFAULT '',
  mail_date timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mail_links_entity CHECK (entity_type IN ('customer', 'opportunity', 'quote', 'task')),
  CONSTRAINT mail_links_unique UNIQUE (account_id, message_id, entity_type, entity_id)
);
CREATE INDEX IF NOT EXISTS mail_links_entity_idx ON core_schema.mail_links (entity_type, entity_id);
