-- 0045: cấp sẵn `hrm.request.approve` cho cấp trên GIÁN TIẾP (trên cả quản lý trực tiếp) theo sơ đồ tổ chức của những người
-- đang vào được HRM mà chưa có quyền duyệt. Trước đây các route "Việc cần xử lý" (/v1/tasks/.../actions) chỉ đòi `hrm.read` rồi
-- xét phạm vi theo sơ đồ tổ chức, nên những người này duyệt/từ chối được đơn của cấp dưới mà không cần quyền duyệt. Từ nay các
-- route đó đòi `hrm.request.approve` (hoặc được giao đúng đơn) như mọi route duyệt khác; quản lý trực tiếp, người giữ chức danh
-- dự phòng, người được Quy trình giao vẫn vào được qua đường "được giao" nên không cần cấp. Cấp ở đây để cấp trên gián tiếp
-- (vd. Tổng giám đốc trên các trưởng phòng) không mất việc đang làm được; phạm vi vẫn do sơ đồ tổ chức giới hạn.
-- Chỉ cấp cho người dùng đang hoạt động, không phải quản trị tenant, đã có ít nhất một quyền HRM và chưa có `hrm.request.approve`,
-- `hrm.request.approve.all` hay `hrm.manage`. Quản trị tenant tự gỡ ở màn Phân quyền. Chạy lại chỉ thêm dòng còn thiếu.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

WITH RECURSIVE live AS (
  SELECT a.user_id, a.node_id, a.reports_to_position_override_id
    FROM core_schema.organization_node_assignments a
    JOIN core_schema.users u ON u.id = a.user_id AND u.status = 'active' AND u.is_active = true
   WHERE a.deleted_at IS NULL AND a.status = 'active'
),
-- Chuỗi báo cáo của từng phân công: depth 0 là chức danh quản lý trực tiếp, depth >= 1 là cấp trên gián tiếp.
chain(user_id, position_id, depth, path) AS (
  SELECT l.user_id,
         COALESCE(l.reports_to_position_override_id, n.reports_to_position_id),
         0,
         ARRAY[l.node_id]
    FROM live l
    JOIN core_schema.organization_nodes n ON n.id = l.node_id AND n.deleted_at IS NULL
   WHERE COALESCE(l.reports_to_position_override_id, n.reports_to_position_id) IS NOT NULL
  UNION ALL
  SELECT c.user_id, n.reports_to_position_id, c.depth + 1, c.path || n.id
    FROM chain c
    JOIN core_schema.organization_nodes n ON n.id = c.position_id AND n.deleted_at IS NULL
   WHERE n.reports_to_position_id IS NOT NULL
     AND NOT (n.id = ANY (c.path))
     AND c.depth < 50
),
skip_level AS (
  SELECT DISTINCT l.user_id
    FROM chain c
    JOIN live l ON l.node_id = c.position_id AND l.user_id <> c.user_id
   WHERE c.depth >= 1
),
held AS (
  SELECT ur.user_id, pa.action_key
    FROM core_schema.user_roles ur
    JOIN core_schema.role_permissions rp ON rp.role_id = ur.role_id
    JOIN core_schema.permission_actions pa ON pa.permission_id = rp.permission_id
  UNION
  SELECT g.user_id, g.action_key FROM core_schema.user_permission_grants g
)
INSERT INTO core_schema.user_permission_grants(user_id, action_key, granted_by)
SELECT s.user_id, 'hrm.request.approve', NULL::uuid
  FROM skip_level s
 WHERE EXISTS (SELECT 1 FROM held h WHERE h.user_id = s.user_id AND h.action_key LIKE 'hrm.%')
   AND NOT EXISTS (
     SELECT 1 FROM held h
      WHERE h.user_id = s.user_id
        AND h.action_key IN ('hrm.request.approve', 'hrm.request.approve.all', 'hrm.manage', 'tenant.manage')
   )
   AND NOT EXISTS (
     SELECT 1 FROM core_schema.user_roles ur
       JOIN core_schema.roles r ON r.id = ur.role_id
      WHERE ur.user_id = s.user_id AND r.key = 'tenant-admin'
   )
ON CONFLICT DO NOTHING;
