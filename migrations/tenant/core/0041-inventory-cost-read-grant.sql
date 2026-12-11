-- 0041: cấp sẵn `inventory.cost.read` (xem giá vốn, đơn giá nhập, giá trị tồn) cho mọi gói quyền và người dùng đang vào được Kho.
-- Trước đây quyền này gần như không được kiểm: ai có `inventory.read` cũng thấy giá vốn ở báo cáo, chứng từ, kiểm kê, danh mục vật tư.
-- Từ nay API Kho che giá vốn với người không có quyền này. Để KHÔNG ai đang xem giá bỗng mất cột giá, gắn quyền này vào mọi gói
-- quyền đã có `inventory.read` (hoặc một quyền Kho bao hàm quyền xem: đảo chứng từ, xoá vĩnh viễn vật tư) và vào quyền cấp thẳng
-- cho người dùng tương tự. Quản trị tenant tự gỡ ở màn Phân quyền với vai trò không nên thấy giá vốn (vd thủ kho).
-- Chạy một lần theo ledger của migrator; chạy lại cũng chỉ thêm dòng còn thiếu. Gói quyền đã có `inventory.manage` đã bao hàm sẵn.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

INSERT INTO core_schema.permission_actions(permission_id, action_key)
SELECT DISTINCT pa.permission_id, 'inventory.cost.read'
  FROM core_schema.permission_actions pa
 WHERE pa.action_key IN ('inventory.read', 'inventory.document.reverse', 'inventory.material.delete')
ON CONFLICT DO NOTHING;

INSERT INTO core_schema.user_permission_grants(user_id, action_key, granted_by)
SELECT DISTINCT g.user_id, 'inventory.cost.read', NULL::uuid
  FROM core_schema.user_permission_grants g
 WHERE g.action_key IN ('inventory.read', 'inventory.document.reverse', 'inventory.material.delete')
ON CONFLICT DO NOTHING;
