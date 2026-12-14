-- Phạm vi xem theo nhánh sơ đồ tổ chức: cấp cho một người (grantee_type 'user') hoặc mọi người giữ một vai trò ('role')
-- quyền XEM dữ liệu của mọi nhân sự thuộc một nhánh đơn vị, luôn gồm đơn vị con. target_type 'UNITS' dùng các đơn vị chọn
-- sẵn trong unit_ids; 'OWN_UNIT' dùng đơn vị của chính người được cấp (theo chức danh đang giữ). areas là loại dữ liệu được
-- mở (danh mục DATA_SCOPE_AREAS trong contracts-identity, API kiểm khoá hợp lệ). Phạm vi chỉ mở rộng quyền đọc, không
-- cho duyệt hay sửa. Bảng mới, chưa có dòng nào: không gán cho ai, việc cấp làm trên web (màn Phân quyền).
-- Gắn trigger tăng revision quyền như các bảng phân quyền khác để cache quyền được làm mới.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS core_schema.data_scope_grants (
  id uuid PRIMARY KEY,
  grantee_type varchar(16) NOT NULL,
  grantee_id uuid NOT NULL,
  target_type varchar(16) NOT NULL,
  unit_ids uuid[] NOT NULL DEFAULT '{}',
  areas text[] NOT NULL,
  note text,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT data_scope_grants_grantee_type CHECK (grantee_type IN ('user', 'role')),
  CONSTRAINT data_scope_grants_target_type CHECK (target_type IN ('UNITS', 'OWN_UNIT')),
  CONSTRAINT data_scope_grants_units CHECK (target_type = 'OWN_UNIT' OR cardinality(unit_ids) > 0),
  CONSTRAINT data_scope_grants_areas CHECK (cardinality(areas) > 0)
);

CREATE INDEX IF NOT EXISTS data_scope_grants_grantee_idx
  ON core_schema.data_scope_grants (grantee_type, grantee_id);

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'rbac_revision_data_scope_grants'
      AND tgrelid = 'core_schema.data_scope_grants'::regclass
  ) THEN
    CREATE TRIGGER rbac_revision_data_scope_grants
      AFTER INSERT OR UPDATE OR DELETE ON core_schema.data_scope_grants
      FOR EACH STATEMENT EXECUTE FUNCTION core_schema.bump_authorization_revision();
  END IF;
END $$;
