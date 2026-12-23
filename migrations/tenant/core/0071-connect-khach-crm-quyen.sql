-- 0071: SVN Connect theo mẫu khách hàng (đợt 23/12 tối) — NỀN chung cho các phần sau (0072-0079).
-- * Gắn tài khoản khách với KHÁCH HÀNG CRM (công ty) và NGƯỜI LIÊN HỆ CRM: `crm_customer_id`, `crm_contact_id` (không khoá ngoại cứng sang crm_schema,
--   cùng cách `workspace_schema.customers.crm_customer_id`; tenant chưa bật CRM vẫn chạy). Lời mời mang sẵn liên kết này để khách vào là đã gắn.
-- * Quyền của khách trong cổng (màn 5 mẫu): `portal_permissions` ⊆ {chat, orders.view, documents.approve}; luôn có `chat`.
--   `documents.approve` kéo theo `orders.view` (chuẩn hoá ở hợp đồng `normalizePortalPermissions`).
-- Chỉ thêm cột có thể rỗng/có mặc định; chạy lại nhiều lần vẫn an toàn; api cũ không đọc các cột mới.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE connect_schema.customer_accounts ADD COLUMN IF NOT EXISTS crm_customer_id uuid;
ALTER TABLE connect_schema.customer_accounts ADD COLUMN IF NOT EXISTS crm_contact_id uuid;
ALTER TABLE connect_schema.customer_accounts ADD COLUMN IF NOT EXISTS portal_permissions text[] NOT NULL DEFAULT ARRAY['chat']::text[];
COMMENT ON COLUMN connect_schema.customer_accounts.crm_customer_id IS 'Khách hàng CRM (crm_schema.customers.id) mà tài khoản này thuộc về; null = chưa gắn';
COMMENT ON COLUMN connect_schema.customer_accounts.crm_contact_id IS 'Người liên hệ CRM (crm_schema.customer_contacts.id) tương ứng; null = chưa gắn';
COMMENT ON COLUMN connect_schema.customer_accounts.portal_permissions IS 'Quyền trong cổng khách: chat | orders.view | documents.approve';
CREATE INDEX IF NOT EXISTS customer_accounts_crm_customer_idx ON connect_schema.customer_accounts(crm_customer_id) WHERE crm_customer_id IS NOT NULL;

ALTER TABLE connect_schema.customer_invitations ADD COLUMN IF NOT EXISTS crm_customer_id uuid;
ALTER TABLE connect_schema.customer_invitations ADD COLUMN IF NOT EXISTS crm_contact_id uuid;
ALTER TABLE connect_schema.customer_invitations ADD COLUMN IF NOT EXISTS portal_permissions text[];
COMMENT ON COLUMN connect_schema.customer_invitations.crm_customer_id IS 'Khách hàng CRM gắn sẵn cho người vào bằng lời mời này; null = không gắn';
COMMENT ON COLUMN connect_schema.customer_invitations.portal_permissions IS 'Quyền cấp cho người vào bằng lời mời này; null = mặc định {chat}';

-- Hội thoại/nhóm gắn với một đơn hàng CRM (mẫu màn 6 "Gắn với đơn", màn 28 "chat riêng của đơn").
ALTER TABLE connect_schema.conversations ADD COLUMN IF NOT EXISTS crm_order_id uuid;
COMMENT ON COLUMN connect_schema.conversations.crm_order_id IS 'Đơn hàng CRM (crm_schema.sales_orders.id) mà hội thoại/nhóm gắn với; null = không gắn';
CREATE INDEX IF NOT EXISTS conversations_crm_order_idx ON connect_schema.conversations(crm_order_id) WHERE crm_order_id IS NOT NULL;

-- Thẻ nghiệp vụ ERP trong chat (hợp đồng connect-erp-card.ts): tin `kind = 'erp_card'`, nội dung `erp_card` (ConnectErpCard).
ALTER TABLE connect_schema.messages ADD COLUMN IF NOT EXISTS erp_card jsonb;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'messages_kind_check' AND conrelid = 'connect_schema.messages'::regclass
       AND pg_get_constraintdef(oid) LIKE '%erp_card%'
  ) THEN
    ALTER TABLE connect_schema.messages DROP CONSTRAINT IF EXISTS messages_kind_check;
    ALTER TABLE connect_schema.messages ADD CONSTRAINT messages_kind_check CHECK (kind IN ('text', 'system', 'call', 'erp_card'));
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS messages_erp_card_record_idx
  ON connect_schema.messages ((erp_card ->> 'source'), (erp_card ->> 'recordId'))
  WHERE kind = 'erp_card';
