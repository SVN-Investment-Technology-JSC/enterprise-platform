-- Mail (ứng dụng lõi): webmail nối hộp thư của nhà cung cấp mail hosting qua IMAP/SMTP. ERP KHÔNG lưu thư; hai bảng này chỉ giữ
-- cấu hình máy chủ của tenant và tài khoản hộp thư của từng người.
-- * mail_server_settings: một dòng duy nhất mỗi tenant (id luôn true), quản trị nhập máy chủ IMAP/SMTP; allow_invalid_certificate mặc định tắt.
-- * mail_accounts: mỗi người dùng NHIỀU hộp thư (giới hạn mềm max_accounts_per_user, mỗi hộp có tên hiển thị, màu, chữ ký, mặc định gửi từ, thứ tự); mật khẩu hộp thư lưu dạng mã hoá AES-256-GCM (password_cipher, khoá nằm ở biến môi trường
--   của dịch vụ, không nằm trong DB), không bao giờ đọc ra API. status 'auth_failed' nghĩa là mật khẩu sai: hệ thống dừng tự thử lại cho tới khi người dùng nhập lại.
--   last_active_at và notified_* phục vụ báo thư mới (chỉ quét hộp thư của người đang dùng Mail gần đây).
-- Chỉ thêm bảng mới, chạy lại nhiều lần vẫn an toàn; không gán quyền cho ai (mail.use, mail.settings cấu hình ở web). Bản app cũ không đọc các bảng này;
-- bản app mới chịu được khi chưa chạy migration (Mail báo chưa sẵn sàng, các chức năng khác không đổi).
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS core_schema.mail_server_settings (
  id boolean PRIMARY KEY DEFAULT true,
  enabled boolean NOT NULL DEFAULT true,
  imap_host varchar(253) NOT NULL DEFAULT '',
  imap_port integer NOT NULL DEFAULT 993,
  imap_security varchar(10) NOT NULL DEFAULT 'ssl',
  smtp_host varchar(253) NOT NULL DEFAULT '',
  smtp_port integer NOT NULL DEFAULT 465,
  smtp_security varchar(10) NOT NULL DEFAULT 'ssl',
  email_domain varchar(253) NOT NULL DEFAULT '',
  tls_servername varchar(253) NOT NULL DEFAULT '',
  username_mode varchar(10) NOT NULL DEFAULT 'email',
  allow_invalid_certificate boolean NOT NULL DEFAULT false,
  max_attachment_mb integer NOT NULL DEFAULT 20,
  max_accounts_per_user integer NOT NULL DEFAULT 10,
  allow_server_override boolean NOT NULL DEFAULT false,
  save_sent_copy boolean NOT NULL DEFAULT true,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mail_server_settings_singleton CHECK (id),
  CONSTRAINT mail_server_settings_imap_security CHECK (imap_security IN ('ssl', 'starttls')),
  CONSTRAINT mail_server_settings_smtp_security CHECK (smtp_security IN ('ssl', 'starttls')),
  CONSTRAINT mail_server_settings_username_mode CHECK (username_mode IN ('email', 'local')),
  CONSTRAINT mail_server_settings_ports CHECK (imap_port BETWEEN 1 AND 65535 AND smtp_port BETWEEN 1 AND 65535),
  CONSTRAINT mail_server_settings_accounts CHECK (max_accounts_per_user BETWEEN 1 AND 20),
  CONSTRAINT mail_server_settings_attachment CHECK (max_attachment_mb BETWEEN 1 AND 50)
);

CREATE TABLE IF NOT EXISTS core_schema.mail_accounts (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES core_schema.users(id) ON DELETE CASCADE,
  email varchar(254) NOT NULL,
  username varchar(254) NOT NULL,
  password_cipher text NOT NULL,
  display_name varchar(200) NOT NULL DEFAULT '',
  color varchar(9) NOT NULL DEFAULT '#2563eb',
  signature text NOT NULL DEFAULT '',
  is_default boolean NOT NULL DEFAULT false,
  sort_order integer NOT NULL DEFAULT 0,
  notify boolean NOT NULL DEFAULT true,
  server_override jsonb,
  status varchar(16) NOT NULL DEFAULT 'ok',
  last_error varchar(500) NOT NULL DEFAULT '',
  last_checked_at timestamptz,
  last_active_at timestamptz,
  notified_uid_validity bigint,
  notified_uid_next integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mail_accounts_status CHECK (status IN ('ok', 'auth_failed', 'error'))
);
CREATE UNIQUE INDEX IF NOT EXISTS mail_accounts_user_email_uq ON core_schema.mail_accounts (user_id, lower(email));
CREATE INDEX IF NOT EXISTS mail_accounts_active_idx ON core_schema.mail_accounts (last_active_at) WHERE status = 'ok';

-- ---------------------------------------------------------------------------------------------------------------------------------
-- Phần mở rộng (cùng migration vì 0057 chưa áp ở đâu): nhiều chữ ký, mẫu thư, luật tự động, trả lời tự động, gửi hẹn giờ, nhóm người nhận,
-- liên kết thư với nghiệp vụ. ERP vẫn KHÔNG lưu thư; riêng thư HẸN GIỜ giữ nội dung và tệp tạm trong DB tới lúc gửi rồi xoá.
-- ---------------------------------------------------------------------------------------------------------------------------------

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
