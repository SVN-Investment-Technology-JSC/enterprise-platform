-- 0072: SVN Connect: phía DOANH NGHIỆP của tài khoản khách dùng chung (platform 0036, docs/svn-connect-mau/w0.md).
-- * `customer_accounts.privacy`: bản sao quyền riêng tư của tài khoản (ConnectAccountPrivacy: đã xem, đang nhập, lưu lịch sử, tự xoá tin...) để phần chat của doanh
--   nghiệp áp được mà không đọc chéo DB nền tảng; máy chủ đồng bộ xuống mọi doanh nghiệp mỗi khi khách đổi. null = mặc định.
-- * Lưu vết người mời (`invited_by_kind/id/name`, `invited_via`, `invited_at`): khách vào doanh nghiệp này nhờ ai, qua link/QR/mã/nhân viên thêm.
-- * `customer_invitations.short_code_hash`: sha256 của mã mời gõ tay (ABC-7K2Q), cũng mở được lời mời như mã dài; duy nhất.
-- Chỉ thêm cột có thể rỗng và chỉ mục; chạy lại nhiều lần vẫn an toàn; api cũ không đọc các cột mới (api mới chưa thấy cột thì bỏ qua).
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE connect_schema.customer_accounts
  ADD COLUMN IF NOT EXISTS privacy jsonb,
  ADD COLUMN IF NOT EXISTS invited_by_kind varchar(16),
  ADD COLUMN IF NOT EXISTS invited_by_id uuid,
  ADD COLUMN IF NOT EXISTS invited_by_name varchar(120),
  ADD COLUMN IF NOT EXISTS invited_via varchar(16),
  ADD COLUMN IF NOT EXISTS invited_at timestamptz;
COMMENT ON COLUMN connect_schema.customer_accounts.privacy IS 'Bản sao ConnectAccountPrivacy của tài khoản chung (nền tảng); null = mặc định';
COMMENT ON COLUMN connect_schema.customer_accounts.invited_by_kind IS 'Người mời khách vào doanh nghiệp: staff | customer | company_link; null = chưa ghi';
COMMENT ON COLUMN connect_schema.customer_accounts.invited_via IS 'Vào qua: link | qr | code | staff_added';

ALTER TABLE connect_schema.customer_invitations ADD COLUMN IF NOT EXISTS short_code_hash char(64);
COMMENT ON COLUMN connect_schema.customer_invitations.short_code_hash IS 'sha256 của mã mời gõ tay (ABC-7K2Q); null = lời mời trước 0072 / máy chủ chưa cấp mã ngắn';
CREATE UNIQUE INDEX IF NOT EXISTS customer_invitations_short_code_idx ON connect_schema.customer_invitations(short_code_hash) WHERE short_code_hash IS NOT NULL;
