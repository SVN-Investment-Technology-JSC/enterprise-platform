-- 0076: SVN Connect ↔ CRM (đợt "Connect theo mẫu khách hàng" 23/12, phần W4): đơn hàng của khách, thẻ nghiệp vụ ERP trong chat, thông báo khuyến mãi.
-- * `customer_invitations.crm_customer_label`: nhãn khách hàng CRM chụp lúc tạo lời mời ("KH0123 – Cty Minh Phát", mẫu màn 1) để trang mời công khai
--   không phải gọi CRM. Liên kết thật nằm ở `crm_customer_id`/`crm_contact_id` (0071).
-- * `customer_accounts.promotions_opt_out`: khách tắt nhận thông báo chương trình khuyến mãi.
-- * `settings.crm_settings`: cấu hình phần CRM của Connect theo công ty (hạn mức đợt khuyến mãi mỗi ngày, số khách tối đa một đợt, nhịp làm mới thẻ);
--   null = mặc định trong code (`CONNECT_CRM_DEFAULT_SETTINGS`).
-- * `erp_card_actions`: ai bấm nút nào trên thẻ ERP (khách "Xác nhận" / "Yêu cầu chỉnh sửa" đợt thanh toán...). CHỈ ghi nhận trong Connect, KHÔNG đổi
--   trạng thái kế toán ở CRM. Mỗi tin thẻ chốt một lần (chỉ mục duy nhất theo `message_id`).
-- * `promotions`, `promotion_deliveries`: đợt thông báo khuyến mãi nhân viên gửi và tin thẻ đã gửi tới từng tài khoản khách (không gửi trùng).
-- Chỉ thêm cột có thể rỗng/có mặc định và bảng mới; chạy lại nhiều lần vẫn an toàn; api cũ không đọc các cột/bảng mới. Chạy TRƯỚC khi đưa api mới lên
-- (api mới chưa thấy bảng thì: bấm nút thẻ trả 503, gửi khuyến mãi trả 503, nhãn CRM trên trang mời để trống).
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE connect_schema.customer_invitations ADD COLUMN IF NOT EXISTS crm_customer_label text;
COMMENT ON COLUMN connect_schema.customer_invitations.crm_customer_label IS 'Nhãn khách hàng CRM lúc tạo lời mời ("KH0123 – Cty Minh Phát"), hiện trên trang mời; null = không gắn';

ALTER TABLE connect_schema.customer_accounts ADD COLUMN IF NOT EXISTS promotions_opt_out boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN connect_schema.customer_accounts.promotions_opt_out IS 'Khách tắt nhận thông báo chương trình khuyến mãi';

ALTER TABLE connect_schema.settings ADD COLUMN IF NOT EXISTS crm_settings jsonb;
COMMENT ON COLUMN connect_schema.settings.crm_settings IS 'Cấu hình CRM của Connect (ConnectCrmSettings); null = mặc định';

CREATE TABLE IF NOT EXISTS connect_schema.erp_card_actions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id uuid NOT NULL REFERENCES connect_schema.messages(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES connect_schema.conversations(id) ON DELETE CASCADE,
  source varchar(40) NOT NULL,
  record_id varchar(80) NOT NULL,
  action_id varchar(40) NOT NULL,
  note text CHECK (note IS NULL OR length(note) <= 1000),
  actor_type varchar(8) NOT NULL CHECK (actor_type IN ('staff', 'customer')),
  actor_id uuid NOT NULL,
  actor_name text NOT NULL,
  crm_customer_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE connect_schema.erp_card_actions IS 'Nút đã bấm trên thẻ ERP trong chat (xác nhận / yêu cầu chỉnh sửa...); không đổi dữ liệu kế toán ở CRM';
CREATE UNIQUE INDEX IF NOT EXISTS erp_card_actions_message_uq ON connect_schema.erp_card_actions(message_id);
CREATE INDEX IF NOT EXISTS erp_card_actions_record_idx ON connect_schema.erp_card_actions(source, record_id, created_at DESC);

CREATE TABLE IF NOT EXISTS connect_schema.promotions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title varchar(120) NOT NULL,
  content text NOT NULL CHECK (length(content) <= 2000),
  image_url text,
  valid_from date,
  valid_to date,
  crm_promotion_id uuid,
  crm_promotion jsonb,
  audience jsonb NOT NULL,
  recipients integer NOT NULL DEFAULT 0,
  skipped integer NOT NULL DEFAULT 0,
  created_by uuid NOT NULL,
  created_by_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE connect_schema.promotions IS 'Đợt thông báo chương trình khuyến mãi nhân viên gửi cho khách đã gắn CRM';
CREATE INDEX IF NOT EXISTS promotions_created_idx ON connect_schema.promotions(created_at DESC);

CREATE TABLE IF NOT EXISTS connect_schema.promotion_deliveries (
  promotion_id uuid NOT NULL REFERENCES connect_schema.promotions(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES connect_schema.customer_accounts(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES connect_schema.conversations(id) ON DELETE CASCADE,
  message_id uuid REFERENCES connect_schema.messages(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (promotion_id, account_id)
);
CREATE INDEX IF NOT EXISTS promotion_deliveries_account_idx ON connect_schema.promotion_deliveries(account_id, created_at DESC);
