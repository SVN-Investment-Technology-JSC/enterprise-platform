-- 0077: SVN Connect theo mẫu khách hàng (đợt 23/12, phần W5) — "⚡ Biến thành…": tin nhắn của khách → nghiệp vụ ERP, và Hub "Liên kết từ chat".
-- * `work_links`: LIÊN KẾT tin Connect ↔ bản ghi ERP vừa tạo từ tin đó (công việc, dự án, hợp đồng, hoá đơn = đợt thanh toán, sự cố bảo trì,
--   yêu cầu hỗ trợ = yêu cầu bảo hành CRM). Bản ghi THẬT vẫn ở phân hệ gốc; ở đây chỉ giữ mã, tên và BẢN ĐỆM trạng thái để Hub hiện nhanh và
--   để mỗi bản ghi "mở lại đúng đoạn chat gốc". Không khoá ngoại sang schema của phân hệ khác (tenant chưa bật phân hệ vẫn chạy).
--   `record_id` là chuỗi (id của phân hệ gốc). Một bản ghi chỉ có một liên kết (`kind`, `record_id`). Chỉ nhân viên đọc (không có DTO khách).
-- * `settings.work_settings`: cài đặt của công ty (dự án nhận việc từ khách, từ khoá gợi ý, bật chat phiếu); jsonb rỗng = mặc định trong code.
-- Chỉ thêm bảng mới và cột có mặc định; chạy lại nhiều lần vẫn an toàn; api cũ không đọc bảng/cột mới. api mới gặp DB chưa chạy 0077 thì
-- "Biến thành…" báo "chưa cập nhật CSDL" (503), Hub trống.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS connect_schema.work_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind varchar(20) NOT NULL CHECK (kind IN ('task', 'project', 'contract', 'invoice', 'maintenance', 'support')),
  record_id varchar(160) NOT NULL,
  record_code varchar(120),
  title varchar(300) NOT NULL,
  -- Bản đệm trạng thái (mã gốc của phân hệ, nhãn tiếng Việt), người phụ trách, hạn; cập nhật khi tạo, theo sự kiện (sự cố) hoặc khi Hub đọc lại.
  status varchar(40),
  status_label varchar(120),
  owner_name varchar(180),
  urgent boolean NOT NULL DEFAULT false,
  due_at timestamptz,
  done boolean NOT NULL DEFAULT false,
  status_synced_at timestamptz NOT NULL DEFAULT now(),
  -- Hội thoại và tin GỐC (tin của khách được "biến thành"); tin có thể null khi tạo cho cả hội thoại (nút "Tạo ticket từ chat").
  conversation_id uuid NOT NULL REFERENCES connect_schema.conversations(id) ON DELETE CASCADE,
  message_id uuid,
  -- Chat phiếu (nhóm Connect) mở cho sự cố; thẻ nghiệp vụ đã gửi (tin `erp_card`).
  ticket_conversation_id uuid,
  card_message_id uuid,
  report_message_id uuid,
  customer_id uuid,
  crm_customer_id uuid,
  staff_path varchar(400),
  created_by uuid NOT NULL,
  created_by_name varchar(180),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE connect_schema.work_links IS 'Liên kết tin Connect ↔ bản ghi ERP tạo từ tin đó (Biến thành…, Hub Liên kết từ chat); chỉ nhân viên đọc';
COMMENT ON COLUMN connect_schema.work_links.record_id IS 'Id bản ghi ở phân hệ gốc (công việc, dự án, hợp đồng, đợt thanh toán, phiếu bảo trì, yêu cầu bảo hành)';
COMMENT ON COLUMN connect_schema.work_links.status IS 'Bản đệm mã trạng thái của phân hệ gốc; nguồn đúng là phân hệ gốc';

CREATE UNIQUE INDEX IF NOT EXISTS work_links_record_uidx ON connect_schema.work_links (kind, record_id);
CREATE INDEX IF NOT EXISTS work_links_conversation_idx ON connect_schema.work_links (conversation_id, created_at DESC);
CREATE INDEX IF NOT EXISTS work_links_ticket_idx ON connect_schema.work_links (ticket_conversation_id) WHERE ticket_conversation_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS work_links_created_idx ON connect_schema.work_links (created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS work_links_creator_idx ON connect_schema.work_links (created_by, created_at DESC);

ALTER TABLE connect_schema.settings ADD COLUMN IF NOT EXISTS work_settings jsonb NOT NULL DEFAULT '{}'::jsonb;
COMMENT ON COLUMN connect_schema.settings.work_settings IS 'Biến thành…: {taskProjectId, taskProjectName, suggestEnabled, keywords{kind:[...]}, ticketChat}; rỗng = mặc định';
