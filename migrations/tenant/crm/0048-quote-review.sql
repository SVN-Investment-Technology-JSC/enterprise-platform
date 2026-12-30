-- Tách thông tin đơn giá hiển thị khỏi giá vốn và lưu trao đổi nội bộ theo từng lần báo giá.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE crm_schema.quote_versions ADD COLUMN IF NOT EXISTS price_parts jsonb;
CREATE TABLE IF NOT EXISTS crm_schema.quote_reviews (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  quote_id uuid NOT NULL REFERENCES crm_schema.quotes(id) ON DELETE CASCADE,
  version_no integer NOT NULL,
  actor_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  entry jsonb NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_quote_reviews_latest ON crm_schema.quote_reviews(quote_id, id DESC);
