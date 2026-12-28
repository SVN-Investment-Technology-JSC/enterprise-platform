-- 0039: Tên phân hệ Trợ lý trong danh mục chung đổi từ "Trợ lý Savina" thành "Trợ lý AI" (hệ thống chạy cho mọi công ty; tên riêng của
-- từng công ty đặt ở Giao diện → Trợ lý AI, mặc định "ERP AI"). Chỉ đổi khi tên vẫn là tên cũ; chạy lại nhiều lần vẫn an toàn.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

UPDATE module_registry_schema.modules
   SET name = 'Trợ lý AI'
 WHERE key = 'assistant' AND name = 'Trợ lý Savina';
