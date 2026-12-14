-- Phạm vi dữ liệu của quyền: "được thấy bản ghi của AI" khi đã có một action (xem packages/contracts/identity/src/lib/data-scope.ts).
-- Cột `scope` (jsonb) nằm ở liên kết Vai trò-Permission và ở quyền bổ sung gán thẳng cho người dùng. NULL nghĩa là
-- "theo quy tắc hiện tại của phân hệ", đúng với mọi quyền đã cấp trước đây, nên nâng cấp không làm ai thấy thêm hay mất bản ghi.
-- Giá trị khác NULL có dạng { "mode": "all" } hoặc { "mode": "sources", "sources": [...] } và chỉ có nghĩa với action trong
-- TENANT_SCOPABLE_ACTIONS; API kiểm hợp lệ khi ghi. Hai bảng đã có trigger tăng revision nên cache quyền vô hiệu khi đổi.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE core_schema.role_permissions ADD COLUMN IF NOT EXISTS scope jsonb;
ALTER TABLE core_schema.user_permission_grants ADD COLUMN IF NOT EXISTS scope jsonb;
