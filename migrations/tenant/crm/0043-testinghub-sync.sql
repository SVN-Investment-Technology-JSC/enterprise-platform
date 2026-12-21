-- Đồng bộ báo giá với Testinghub (phiếu khối lượng thí nghiệm).
--
-- `quote_lines`: ba cột Thiết bị của dòng dịch vụ thí nghiệm (nhà máy, cấp điện áp kV, ký hiệu thiết bị). Dòng có thiết
-- bị thành chỉ tiêu của thiết bị đó trên phiếu Testinghub; dòng không có thiết bị (phí, công tác) không sang. Dòng cũ để
-- trống.
--
-- `quotes.external_*`: liên kết với bản ghi ở hệ ngoài. `external_system` = 'testinghub', `external_id` = id phiếu gốc bên
-- đó; một báo giá chỉ liên kết một phiếu và ngược lại. `external_origin`: 'ERP' là báo giá lập ở ERP đã gửi sang,
-- 'EXTERNAL' là báo giá do job tạo từ phiếu lập bên Testinghub. `external_status` là trạng thái phiếu bên đó ở lần đọc
-- gần nhất; `external_hash` là mã băm nội dung phiếu đã ghi vào báo giá; `external_error` là lỗi lần gửi gần nhất (ví dụ
-- mã dịch vụ chưa có ở Testinghub), xoá khi gửi được.
--
-- `quote_versions.external_id`: phiếu bên Testinghub tương ứng với phiên bản này.
--
-- `external_sync_state`: mỗi hệ ngoài một dòng: lúc bật đồng bộ (báo giá chấp nhận trước mốc này không gửi), con trỏ
-- danh sách thay đổi, lần chạy gần nhất và lỗi.
--
-- Chạy lại được; dữ liệu cũ không đổi.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE crm_schema.quote_lines
    ADD COLUMN IF NOT EXISTS plant_name  VARCHAR(500),
    ADD COLUMN IF NOT EXISTS voltage_kv  NUMERIC(8, 2) CHECK (voltage_kv IS NULL OR voltage_kv >= 0),
    ADD COLUMN IF NOT EXISTS device_name VARCHAR(500);

ALTER TABLE crm_schema.quotes
    ADD COLUMN IF NOT EXISTS external_system    VARCHAR(20),
    ADD COLUMN IF NOT EXISTS external_id        VARCHAR(64),
    ADD COLUMN IF NOT EXISTS external_origin    VARCHAR(16) CHECK (external_origin IS NULL OR external_origin IN ('ERP', 'EXTERNAL')),
    ADD COLUMN IF NOT EXISTS external_status    VARCHAR(30),
    ADD COLUMN IF NOT EXISTS external_hash      CHAR(64),
    ADD COLUMN IF NOT EXISTS external_synced_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS external_error     VARCHAR(1000),
    ADD COLUMN IF NOT EXISTS external_error_at  TIMESTAMPTZ;

CREATE UNIQUE INDEX IF NOT EXISTS uq_crm_quotes_external
    ON crm_schema.quotes (external_system, external_id) WHERE external_id IS NOT NULL;
-- Báo giá khách đã chấp nhận chưa gửi sang hệ ngoài: job quét mỗi lượt.
CREATE INDEX IF NOT EXISTS ix_crm_quotes_external_pending
    ON crm_schema.quotes (updated_at) WHERE status = 'ACCEPTED' AND external_id IS NULL;

ALTER TABLE crm_schema.quote_versions
    ADD COLUMN IF NOT EXISTS external_id VARCHAR(64);

CREATE UNIQUE INDEX IF NOT EXISTS uq_crm_quote_versions_external
    ON crm_schema.quote_versions (external_id) WHERE external_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS crm_schema.external_sync_state (
    system          VARCHAR(20) PRIMARY KEY,
    enabled_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    changes_cursor  VARCHAR(100),
    last_run_at     TIMESTAMPTZ,
    last_success_at TIMESTAMPTZ,
    last_error      VARCHAR(1000),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
