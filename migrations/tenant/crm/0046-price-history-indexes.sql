-- CRM · Gợi ý giá bán khi lập báo giá: tra các dòng báo giá, dòng đơn bán theo mặt hàng.
-- Hai bảng này trước giờ chỉ có chỉ mục theo phiên bản, theo đơn, nên tra theo mặt hàng phải quét cả bảng.
-- Chỉ thêm chỉ mục, không đổi dữ liệu; bản app cũ chạy bình thường. Chạy lại được.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE INDEX IF NOT EXISTS ix_crm_quote_lines_material ON crm_schema.quote_lines (material_id);
CREATE INDEX IF NOT EXISTS ix_crm_sales_order_lines_material ON crm_schema.sales_order_lines (material_id);
