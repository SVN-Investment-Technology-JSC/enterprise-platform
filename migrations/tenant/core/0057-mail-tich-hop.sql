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
