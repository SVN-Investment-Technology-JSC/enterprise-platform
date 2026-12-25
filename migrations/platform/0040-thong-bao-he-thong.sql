-- 0040: thông báo hệ thống của Super admin (bảo trì, nghỉ lễ...) phát tới mọi người dùng của tất cả hoặc một số doanh nghiệp.
-- * subscription_schema.platform_announcements: lịch sử đã gửi. `id` do trình duyệt tạo cho mỗi lần soạn nên gửi lại cùng mã không phát
--   trùng. `tenant_ids` là các doanh nghiệp đã phát tới lúc gửi (cũng là quyền xem: người dùng chỉ đọc được thông báo của doanh nghiệp mình).
--   `recipient_estimate` là số người dùng đang hoạt động lúc gửi (null khi không đếm được).
-- Việc phát đi bằng outbox nền tảng (mỗi doanh nghiệp một sự kiện `platform.announcement.published`), ghi cùng giao dịch với dòng này.
-- Chỉ thêm bảng mới; chạy lại nhiều lần vẫn an toàn; api cũ không đọc bảng này.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS subscription_schema.platform_announcements (
  id uuid PRIMARY KEY,
  kind varchar(20) NOT NULL CHECK (kind IN ('maintenance', 'holiday', 'other')),
  title varchar(200) NOT NULL,
  body text NOT NULL CHECK (char_length(body) <= 4000),
  scope varchar(10) NOT NULL CHECK (scope IN ('all', 'tenants')),
  tenant_ids uuid[] NOT NULL,
  recipient_estimate integer,
  created_by uuid NOT NULL,
  created_by_name varchar(200),
  created_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE subscription_schema.platform_announcements IS 'Thông báo hệ thống Super admin đã gửi (bảo trì, nghỉ lễ...); tenant_ids là doanh nghiệp đã phát tới';

CREATE INDEX IF NOT EXISTS platform_announcements_created_idx
  ON subscription_schema.platform_announcements (created_at DESC);
