-- CRM · Nhập trả hàng khi huỷ đơn bán đã xuất kho.
-- Huỷ đơn có đợt Đã xuất kho thì Bán hàng yêu cầu Kho lập phiếu nhập trả hàng bán NHÁP theo chứng từ xuất của đợt
-- (`POST v1/internal/issue-requests/:id/return`); thủ kho ghi sổ thì đợt trừ số đã giao, công nợ ghi bút đảo.
-- - `return_status`: REQUESTED (đã yêu cầu, chờ Kho ghi sổ), POSTED (Kho đã ghi sổ phiếu nhập trả gần nhất),
--   CANCELLED (thủ kho huỷ phiếu nhập trả); rỗng là chưa từng yêu cầu nhập trả.
-- - `return_document_id`, `return_document_code`: phiếu nhập trả của lần yêu cầu hiện tại ở Kho.
-- - `return_attempt`: lần yêu cầu, ghép vào khoá chống lặp gửi Kho (`crm-delivery-return:<id>[:lần]`) để yêu cầu lại
--   phần còn lại hoặc sau khi Kho huỷ phiếu thì Kho lập phiếu mới.
-- Trạng thái đợt giữ nguyên ràng buộc cũ: trả hết thì đợt sang REVERSED (giao diện ghi "Đã nhập trả").
-- Tương thích ngược: chỉ thêm cột cho phép rỗng hoặc có mặc định; bản app cũ không đọc các cột này. Chạy lại được.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE crm_schema.delivery_plans
    ADD COLUMN IF NOT EXISTS return_document_id UUID,
    ADD COLUMN IF NOT EXISTS return_document_code VARCHAR(100),
    ADD COLUMN IF NOT EXISTS return_status VARCHAR(16),
    ADD COLUMN IF NOT EXISTS return_requested_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS return_attempt INTEGER NOT NULL DEFAULT 1;

ALTER TABLE crm_schema.delivery_plans DROP CONSTRAINT IF EXISTS ck_crm_delivery_plans_return_status;
ALTER TABLE crm_schema.delivery_plans
    ADD CONSTRAINT ck_crm_delivery_plans_return_status
        CHECK (return_status IS NULL OR return_status IN ('REQUESTED', 'POSTED', 'CANCELLED'));

ALTER TABLE crm_schema.delivery_plans DROP CONSTRAINT IF EXISTS ck_crm_delivery_plans_return_attempt;
ALTER TABLE crm_schema.delivery_plans
    ADD CONSTRAINT ck_crm_delivery_plans_return_attempt CHECK (return_attempt >= 1);

-- Đối soát: đợt chờ Kho nhập trả quá lâu.
CREATE INDEX IF NOT EXISTS ix_crm_delivery_plans_return_requested
    ON crm_schema.delivery_plans (return_requested_at)
    WHERE return_status = 'REQUESTED';
