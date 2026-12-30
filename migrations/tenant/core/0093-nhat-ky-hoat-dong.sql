-- 0093: Nhật ký hoạt động (audit trail) của doanh nghiệp — docs/nhat-ky-hoat-dong.md.
-- * core_schema.audit_events: mỗi thao tác của người dùng một dòng (đăng nhập/đăng xuất, tạo/sửa/xoá, xem/xuất/tải dữ liệu nhạy cảm,
--   quản trị, sự kiện bảo mật), chia phân vùng theo tháng của `occurred_at`. Chỉ thêm: trigger chặn UPDATE/DELETE/TRUNCATE, trừ phiên
--   bảo trì của job lưu trữ (`SET LOCAL audit.maintenance = 'on'`). Mỗi dòng mang `hash` = sha256(`prev_hash` + nội dung chuẩn hoá),
--   nối chuỗi theo `seq` (liên tục, không nhảy số) để phát hiện sửa/xoá thẳng trong DB.
-- * core_schema.audit_chain: đầu chuỗi (seq và hash cuối). Người ghi khoá dòng này trong cùng giao dịch nên seq không trùng, không hở.
-- * core_schema.audit_archives: các tháng đã chuyển sang kho lưu trữ (khoá object, số dòng, seq và hash đầu/cuối, sha256 của tệp).
-- * core_schema.audit_events_ensure_partitions(từ ngày, số tháng): tạo phân vùng tháng (kèm trigger chặn TRUNCATE trên từng phân vùng);
--   migration tạo sẵn tháng trước + tháng này + 24 tháng tới, worker tạo tiếp hằng ngày.
-- Chỉ thêm bảng/hàm/trigger mới; chạy lại nhiều lần vẫn an toàn (identity chạy lại core khi tạo tenant); app cũ không đọc/ghi.
-- Không gán quyền: chỉ quản trị doanh nghiệp (vai trò hệ thống tenant-admin) xem nhật ký của mọi người, mỗi người xem của mình.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

CREATE TABLE IF NOT EXISTS core_schema.audit_events (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  seq bigint NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  actor_id uuid,
  actor_name varchar(200),
  actor_email varchar(320),
  session_id uuid,
  category varchar(24) NOT NULL,
  action varchar(240) NOT NULL,
  label varchar(300) NOT NULL,
  module varchar(64),
  service varchar(64),
  method varchar(10),
  route varchar(400),
  path varchar(600),
  target_type varchar(120),
  target_id varchar(200),
  outcome varchar(16) NOT NULL,
  status smallint,
  reason varchar(300),
  ip varchar(64),
  user_agent varchar(400),
  device varchar(160),
  request_id varchar(100),
  duration_ms integer,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  prev_hash char(64),
  hash char(64) NOT NULL,
  PRIMARY KEY (occurred_at, id),
  CONSTRAINT audit_events_category_check CHECK (category IN ('auth', 'create', 'update', 'delete', 'view', 'export', 'download', 'admin', 'security', 'other')),
  CONSTRAINT audit_events_outcome_check CHECK (outcome IN ('success', 'denied', 'failed', 'error'))
) PARTITION BY RANGE (occurred_at);
COMMENT ON TABLE core_schema.audit_events IS 'Nhật ký hoạt động của người dùng (ai, lúc nào, làm gì, trên đối tượng nào, IP, thiết bị, kết quả). Chỉ thêm; hash nối chuỗi theo seq. docs/nhat-ky-hoat-dong.md';
COMMENT ON COLUMN core_schema.audit_events.seq IS 'Số thứ tự liên tục trong chuỗi (audit_chain); hở số = có dòng bị xoá thẳng';
COMMENT ON COLUMN core_schema.audit_events.hash IS 'sha256(prev_hash + nội dung chuẩn hoá của dòng), tính ở ứng dụng';
COMMENT ON COLUMN core_schema.audit_events.detail IS 'Chi tiết không nhạy cảm: tên trường bị đổi, tham số lọc khi xuất, loại thiết bị… Không bao giờ chứa mật khẩu/token/nội dung tin nhắn';

CREATE INDEX IF NOT EXISTS audit_events_actor_idx ON core_schema.audit_events (actor_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS audit_events_seq_idx ON core_schema.audit_events (seq);
CREATE INDEX IF NOT EXISTS audit_events_module_idx ON core_schema.audit_events (module, occurred_at DESC);
CREATE INDEX IF NOT EXISTS audit_events_category_idx ON core_schema.audit_events (category, occurred_at DESC);
CREATE INDEX IF NOT EXISTS audit_events_ip_idx ON core_schema.audit_events (ip, occurred_at DESC) WHERE ip IS NOT NULL;

CREATE TABLE IF NOT EXISTS core_schema.audit_chain (
  id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  last_seq bigint NOT NULL DEFAULT 0,
  last_hash char(64),
  verified_seq bigint NOT NULL DEFAULT 0,
  verified_hash char(64),
  verified_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON COLUMN core_schema.audit_chain.verified_seq IS 'Kiểm chuỗi tăng dần hằng đêm (worker): đã kiểm đúng tới seq này, hash tại đó là verified_hash';
COMMENT ON TABLE core_schema.audit_chain IS 'Đầu chuỗi nhật ký hoạt động: seq và hash của dòng cuối; người ghi khoá dòng này (FOR UPDATE)';
INSERT INTO core_schema.audit_chain (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS core_schema.audit_archives (
  month date PRIMARY KEY,
  object_key text NOT NULL,
  row_count bigint NOT NULL,
  first_seq bigint,
  last_seq bigint,
  first_prev_hash char(64),
  last_hash char(64),
  sha256 char(64) NOT NULL,
  bytes bigint NOT NULL,
  archived_at timestamptz NOT NULL DEFAULT now(),
  purged_at timestamptz
);
COMMENT ON TABLE core_schema.audit_archives IS 'Tháng nhật ký hoạt động đã chuyển sang kho lưu trữ (gzip JSONL). purged_at: đã xoá khỏi kho khi quá thời hạn lưu';

CREATE OR REPLACE FUNCTION core_schema.audit_events_block_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF coalesce(current_setting('audit.maintenance', true), '') = 'on' THEN
    IF TG_LEVEL = 'STATEMENT' THEN RETURN NULL; END IF;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Nhật ký hoạt động chỉ được thêm, không được sửa hay xoá (%).', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END $$;

DROP TRIGGER IF EXISTS audit_events_no_change ON core_schema.audit_events;
CREATE TRIGGER audit_events_no_change
  BEFORE UPDATE OR DELETE ON core_schema.audit_events
  FOR EACH ROW EXECUTE FUNCTION core_schema.audit_events_block_change();
DROP TRIGGER IF EXISTS audit_events_no_truncate ON core_schema.audit_events;
CREATE TRIGGER audit_events_no_truncate
  BEFORE TRUNCATE ON core_schema.audit_events
  FOR EACH STATEMENT EXECUTE FUNCTION core_schema.audit_events_block_change();

CREATE OR REPLACE FUNCTION core_schema.audit_events_ensure_partitions(p_from date, p_months integer) RETURNS integer
LANGUAGE plpgsql AS $$
DECLARE
  m date := date_trunc('month', p_from)::date;
  part text;
  created integer := 0;
BEGIN
  FOR i IN 0..GREATEST(coalesce(p_months, 0), 0) LOOP
    part := format('audit_events_%s', to_char(m, 'YYYYMM'));
    IF to_regclass(format('core_schema.%I', part)) IS NULL THEN
      EXECUTE format(
        'CREATE TABLE IF NOT EXISTS core_schema.%I PARTITION OF core_schema.audit_events FOR VALUES FROM (%L) TO (%L)',
        part, m, (m + interval '1 month')::date
      );
      -- Trigger TRUNCATE không tự sao xuống phân vùng: gắn riêng để TRUNCATE thẳng một tháng cũng bị chặn.
      EXECUTE format(
        'CREATE TRIGGER audit_events_no_truncate BEFORE TRUNCATE ON core_schema.%I FOR EACH STATEMENT EXECUTE FUNCTION core_schema.audit_events_block_change()',
        part
      );
      created := created + 1;
    END IF;
    m := (m + interval '1 month')::date;
  END LOOP;
  RETURN created;
END $$;
COMMENT ON FUNCTION core_schema.audit_events_ensure_partitions(date, integer) IS 'Tạo phân vùng tháng cho audit_events từ tháng của p_from, thêm p_months tháng sau đó; trả số phân vùng mới';

SELECT core_schema.audit_events_ensure_partitions((now() - interval '1 month')::date, 26);
