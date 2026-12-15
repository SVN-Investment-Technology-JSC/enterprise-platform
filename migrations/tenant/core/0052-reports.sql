-- Báo cáo tuỳ biến (ứng dụng lõi "Báo cáo"). Bảng chỉ lưu CÁCH LẤY dữ liệu (khối, nguồn, cột, lọc, nhóm) và ai được
-- xem; số liệu luôn do phân hệ gốc tính lại bằng quyền của người xem. Mẫu hệ thống nằm trong mã, không có dòng ở đây.
-- report_shares: chia sẻ cho người ('user'), đơn vị ('unit', include_children gồm đơn vị con) hoặc vai trò ('role').
-- report_pins: báo cáo người dùng ghim (report_id dạng text để ghim được cả mẫu hệ thống 'tpl-...').
-- Bảng mới, không đụng dữ liệu cũ; không gán quyền cho ai.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS core_schema.reports (
  id uuid PRIMARY KEY,
  name varchar(200) NOT NULL,
  description text NOT NULL DEFAULT '',
  category varchar(32) NOT NULL,
  body jsonb NOT NULL,
  owner_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CONSTRAINT reports_name_not_blank CHECK (length(btrim(name)) > 0)
);
CREATE INDEX IF NOT EXISTS reports_owner_idx ON core_schema.reports (owner_id) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS core_schema.report_shares (
  report_id uuid NOT NULL REFERENCES core_schema.reports(id) ON DELETE CASCADE,
  target_type varchar(8) NOT NULL,
  target_id uuid NOT NULL,
  include_children boolean NOT NULL DEFAULT true,
  can_edit boolean NOT NULL DEFAULT false,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (report_id, target_type, target_id),
  CONSTRAINT report_shares_target_type CHECK (target_type IN ('user', 'unit', 'role'))
);
CREATE INDEX IF NOT EXISTS report_shares_target_idx ON core_schema.report_shares (target_type, target_id);

CREATE TABLE IF NOT EXISTS core_schema.report_pins (
  user_id uuid NOT NULL,
  report_id varchar(64) NOT NULL,
  pinned_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, report_id)
);
