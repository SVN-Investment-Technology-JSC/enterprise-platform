-- Phiếu khối lượng lập bên Testinghub sang ERP thành báo giá.
--
-- `external_inbound`: mỗi phiếu bên hệ ngoài đổi (đọc từ danh sách thay đổi) là một dòng chờ xử lý. Job đọc chi tiết
-- phiếu, ghi báo giá (tạo mới, sửa phiên bản Nháp, phiên bản mới, hoặc báo giá mới liên kết bản đã chốt), rồi đánh
-- DONE; không ghi được (mã dịch vụ chưa có ở Kho, không tìm được người phụ trách...) thì ERROR kèm lý do và thử lại
-- sau. `customer_name` là tên khách trên phiếu lúc ghi gần nhất: phiếu đổi khách thì khớp lại khách CRM.
-- Mã băm nội dung phiếu đã ghi nằm ở `quotes.external_hash` (0043): nội dung như cũ thì không ghi lại.
--
-- `external_sync_state.inbound_enabled_at`: lúc bật chiều này (lần chạy đầu ghi); phiếu tạo trước mốc này không sang.
--
-- Chạy lại được.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS crm_schema.external_inbound (
    system          VARCHAR(20) NOT NULL,
    external_id     VARCHAR(64) NOT NULL,
    root_id         VARCHAR(64),
    version_no      INTEGER NOT NULL DEFAULT 1,
    status          VARCHAR(16) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'DONE', 'ERROR')),
    quote_id        UUID,
    title           VARCHAR(600),
    customer_name   VARCHAR(500),
    error           VARCHAR(1000),
    attempts        INTEGER NOT NULL DEFAULT 0,
    next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (system, external_id)
);

CREATE INDEX IF NOT EXISTS ix_crm_external_inbound_due
    ON crm_schema.external_inbound (next_attempt_at) WHERE status <> 'DONE';

ALTER TABLE crm_schema.external_sync_state
    ADD COLUMN IF NOT EXISTS inbound_enabled_at TIMESTAMPTZ;
