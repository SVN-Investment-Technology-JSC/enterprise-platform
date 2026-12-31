-- 0089: chỉ mục cho các truy vấn tra nhân sự theo tài khoản và đi cây đơn vị (tối ưu hiệu năng, chỉ thêm chỉ mục).
-- * `employees(user_id)` còn hoạt động: phạm vi xem theo nhánh, phạm vi khách của ERP Connect, ảnh sơ đồ tổ chức và danh bạ
--   tên tra `employees WHERE user_id = ...` KHÔNG kèm `tenant_id`, nên không dùng được chỉ mục duy nhất `(tenant_id, user_id)`
--   và phải quét cả bảng (đo trên prod: bảng employees bị quét tuần tự hàng trăm lần mỗi giây lúc cao điểm).
-- * `organization_nodes(parent_id)` còn hoạt động: các truy vấn đệ quy đi xuống cây đơn vị nối `c.parent_id = t.id`; chỉ mục
--   sẵn có là `(tree_id, parent_id)` nên không dùng được khi không lọc theo cây.
-- Bảng nhỏ (vài trăm tới vài nghìn dòng) nên tạo chỉ mục thường trong giao dịch của migrator là đủ nhanh; chạy lại an toàn.
-- Không đổi dữ liệu, không gán quyền; api cũ không bị ảnh hưởng.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

CREATE INDEX IF NOT EXISTS employees_user_id_live_idx
  ON core_schema.employees (user_id)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS organization_nodes_parent_live_idx
  ON core_schema.organization_nodes (parent_id)
  WHERE deleted_at IS NULL;
