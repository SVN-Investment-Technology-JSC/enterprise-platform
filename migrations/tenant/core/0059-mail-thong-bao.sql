-- Mail: chế độ báo thư mới theo từng hộp thư ('all' = mọi thư mới chưa đọc; 'important' = chỉ thư gắn cờ hoặc đánh dấu quan trọng cao).
-- Công tắc tổng "Thông báo thư mới" của người dùng KHÔNG nằm ở đây: dùng chung bảng tuỳ chọn thông báo (notification_schema.preferences, phân hệ 'mail').
-- Idempotent; chưa áp lên máy chủ nào. Tenant chưa có cột này vẫn chạy bình thường (mọi thư mới được báo như trước).
ALTER TABLE core_schema.mail_accounts
  ADD COLUMN IF NOT EXISTS notify_mode text NOT NULL DEFAULT 'all' CHECK (notify_mode IN ('all', 'important'));

-- Danh bạ cá nhân của Mail ("Người"): mỗi người dùng một danh bạ riêng (cách ly theo user_id, xoá người dùng thì xoá danh bạ).
-- emails/phones là mảng chuỗi; địa chỉ đầu tiên là địa chỉ chính. Nhóm liên hệ/danh sách phân phối dùng bảng mail_contact_groups (0058).
CREATE TABLE IF NOT EXISTS core_schema.mail_contacts (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES core_schema.users(id) ON DELETE CASCADE,
  name varchar(200) NOT NULL,
  emails jsonb NOT NULL DEFAULT '[]'::jsonb,
  phones jsonb NOT NULL DEFAULT '[]'::jsonb,
  company varchar(200) NOT NULL DEFAULT '',
  job_title varchar(200) NOT NULL DEFAULT '',
  note varchar(2000) NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mail_contacts_user_idx ON core_schema.mail_contacts (user_id, lower(name));

-- Thư mục yêu thích và màu thư mục theo từng hộp thư (đường dẫn thư mục trên máy chủ mail).
CREATE TABLE IF NOT EXISTS core_schema.mail_folder_meta (
  account_id uuid NOT NULL REFERENCES core_schema.mail_accounts(id) ON DELETE CASCADE,
  folder_path varchar(500) NOT NULL,
  color varchar(9) NOT NULL DEFAULT '',
  favorite boolean NOT NULL DEFAULT false,
  PRIMARY KEY (account_id, folder_path)
);
