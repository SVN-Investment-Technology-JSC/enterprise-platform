-- 0043: cấp sẵn các quyền Dự án & Công việc và Quy trình vừa được tách hoặc vừa được thực thi, cho đúng những gói quyền/người dùng
-- đang làm được các việc đó nhờ chỗ API cũ không kiểm quyền riêng. Từ nay API kiểm quyền này; không ai đang làm được việc gì mà mất.
--   * workspace.finance.read/write: trước đây người là chủ nhiệm/quản lý dự án (cần workspace.task.write) xem và sửa tài chính dự án
--     không cần quyền tenant; cấp cho gói/người có workspace.task.write hoặc workspace.project.admin (workspace.manage đã bao hàm).
--   * workspace.customer.write: tạo/sửa khách hàng, hợp đồng (trước đây chỉ cần workspace.task.write);
--     workspace.customer.delete: xoá khách hàng, hợp đồng (workspace.manage không bao hàm, nên cấp thêm cho cả gói có workspace.manage).
--   * workspace.report.export: xuất tệp báo cáo Trung tâm báo cáo (trước đây ai xem được là xuất được); cấp cho gói/người có
--     workspace.read, task.write, project.admin, report.all (workspace.manage đã bao hàm).
--   * workspace.project.create: tạo/nhân bản dự án (trước đây chỉ cần workspace.task.write; workspace.manage đã bao hàm).
--   * procedure.instance.read_sensitive: nay che số tiền trên hồ sơ với người thiếu quyền này; cấp cho mọi gói/người đang có bất kỳ quyền Quy trình.
--   * procedure.instance.create_on_behalf: tạo hồ sơ hộ người khác, cấp cho gói/người có procedure.instance.create.
-- Quản trị tenant tự thu hẹp ở màn Phân quyền sau. Chạy lại chỉ thêm dòng còn thiếu.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TEMP TABLE _rbac_0043_map (new_action text NOT NULL, from_pattern text NOT NULL, exact boolean NOT NULL) ON COMMIT DROP;
INSERT INTO _rbac_0043_map(new_action, from_pattern, exact) VALUES
  ('workspace.finance.read',               'workspace.task.write',      true),
  ('workspace.finance.read',               'workspace.project.admin',   true),
  ('workspace.finance.write',              'workspace.task.write',      true),
  ('workspace.finance.write',              'workspace.project.admin',   true),
  ('workspace.customer.write',             'workspace.task.write',      true),
  ('workspace.customer.write',             'workspace.project.admin',   true),
  ('workspace.customer.delete',            'workspace.task.write',      true),
  ('workspace.customer.delete',            'workspace.project.admin',   true),
  ('workspace.customer.delete',            'workspace.manage',          true),
  ('workspace.report.export',              'workspace.read',            true),
  ('workspace.report.export',              'workspace.task.write',      true),
  ('workspace.report.export',              'workspace.project.admin',   true),
  ('workspace.report.export',              'workspace.report.all',      true),
  ('workspace.project.create',             'workspace.task.write',      true),
  ('workspace.project.create',             'workspace.project.admin',   true),
  ('procedure.instance.read_sensitive',    'procedure.%',               false),
  ('procedure.instance.create_on_behalf',  'procedure.instance.create', true);

INSERT INTO core_schema.permission_actions(permission_id, action_key)
SELECT DISTINCT pa.permission_id, m.new_action
  FROM core_schema.permission_actions pa
  JOIN _rbac_0043_map m
    ON (m.exact AND pa.action_key = m.from_pattern) OR (NOT m.exact AND pa.action_key LIKE m.from_pattern)
ON CONFLICT DO NOTHING;

INSERT INTO core_schema.user_permission_grants(user_id, action_key, granted_by)
SELECT DISTINCT g.user_id, m.new_action, NULL::uuid
  FROM core_schema.user_permission_grants g
  JOIN _rbac_0043_map m
    ON (m.exact AND g.action_key = m.from_pattern) OR (NOT m.exact AND g.action_key LIKE m.from_pattern)
ON CONFLICT DO NOTHING;
