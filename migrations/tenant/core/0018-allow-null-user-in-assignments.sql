-- Cho phép gán vị trí/đơn vị trong sơ đồ tổ chức cho nhân sự không có tài khoản người dùng (nhân sự thời vụ, lao động phổ thông, nhân sự đã nghỉ việc trước đây).
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE core_schema.organization_node_assignments
  ALTER COLUMN user_id DROP NOT NULL;
