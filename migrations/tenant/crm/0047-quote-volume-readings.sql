-- Khối lượng thí nghiệm Trợ lý đọc từ tệp đính kèm báo giá, gửi sang Testinghub làm đề xuất nhà máy, thiết bị, hạng mục.
--
-- `quote_volume_readings`: mỗi tài liệu của báo giá một dòng, đọc từng phần: `next_part` là phần đọc tiếp, `parts` là số
-- phần (biết sau phần đầu); `next_part > parts` là đọc xong. `plants` ghép dần các phần; `current_plant` là nhà máy ở cuối
-- phần vừa đọc. `skipped`: lý do Trợ lý không đọc tệp. Tài liệu có phiên bản mới thì đọc lại từ đầu (`version_no`).
--
-- `quotes.volume_changed_at`: lúc phần đọc đổi, để job đồng bộ gửi lại; trigger ghi, kể cả khi tài liệu bị xoá.
--
-- `external_sync_state.device_types`: tên các loại thiết bị của Testinghub, job đọc mỗi giờ. Rỗng: Testinghub chưa nhận đề xuất.
--
-- Chạy lại được; dữ liệu cũ không đổi.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE crm_schema.quotes
    ADD COLUMN IF NOT EXISTS volume_changed_at TIMESTAMPTZ;

ALTER TABLE crm_schema.external_sync_state
    ADD COLUMN IF NOT EXISTS device_types    JSONB,
    ADD COLUMN IF NOT EXISTS device_types_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS crm_schema.quote_volume_readings (
    document_id   UUID PRIMARY KEY REFERENCES crm_schema.documents (id) ON DELETE CASCADE,
    quote_id      UUID NOT NULL REFERENCES crm_schema.quotes (id) ON DELETE CASCADE,
    version_no    INTEGER NOT NULL,
    parts         INTEGER CHECK (parts IS NULL OR parts >= 1),
    next_part     INTEGER NOT NULL DEFAULT 1 CHECK (next_part >= 1),
    skipped       VARCHAR(16),
    ignored       BOOLEAN NOT NULL DEFAULT false,
    project_name  VARCHAR(500),
    current_plant VARCHAR(500),
    plants        JSONB NOT NULL DEFAULT '[]'::jsonb,
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_by    UUID NOT NULL
);

CREATE INDEX IF NOT EXISTS ix_crm_quote_volume_readings_quote
    ON crm_schema.quote_volume_readings (quote_id);

CREATE OR REPLACE FUNCTION crm_schema.quote_volume_readings_touch() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    UPDATE crm_schema.quotes SET volume_changed_at = now()
     WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.quote_id ELSE NEW.quote_id END;
    RETURN NULL;
END
$$;

DROP TRIGGER IF EXISTS trg_crm_quote_volume_readings_touch ON crm_schema.quote_volume_readings;
CREATE TRIGGER trg_crm_quote_volume_readings_touch
    AFTER INSERT OR UPDATE OR DELETE ON crm_schema.quote_volume_readings
    FOR EACH ROW EXECUTE FUNCTION crm_schema.quote_volume_readings_touch();
