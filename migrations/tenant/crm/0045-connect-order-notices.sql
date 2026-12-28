-- CRM · Thông báo cho khách về đơn bán (SVN Connect, đợt "Connect theo mẫu khách hàng" 23/12, phần W4).
-- Khách theo dõi đơn trong cổng khách (mẫu màn 25–27); đơn trễ thì khách thấy "Trễ N ngày so với kế hoạch · giao mới dự kiến dd/mm · Lý do: …".
-- Bán hàng chưa có chỗ ghi lý do trễ và ngày giao mới DÀNH CHO KHÁCH (ghi chú của đơn là nội bộ), nên thêm một bảng riêng:
-- - `reason`, `revised_date`: nhân viên ghi ở bảng điều khiển đa đơn (màn 28), cần quyền ghi đơn bán và đơn trong phạm vi ghi;
-- - `project_id`: dự án Workspace liên quan (chỉ id, KHÔNG khoá ngoại, như `workspace_schema.customers.crm_customer_id`): Connect đọc tiến độ dự án để
--   tính % tiến độ đơn. Bán hàng không đọc dữ liệu Workspace.
-- Tương thích ngược: chỉ thêm bảng mới; bản app cũ không đọc bảng này. Chạy lại được.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS crm_schema.order_customer_notices (
    order_id     UUID PRIMARY KEY REFERENCES crm_schema.sales_orders (id) ON DELETE CASCADE,
    reason       VARCHAR(500),
    revised_date DATE,
    project_id   UUID,
    updated_by   UUID,
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE crm_schema.order_customer_notices IS 'Thông báo cho khách về đơn (lý do trễ, ngày giao mới) và dự án Workspace liên quan; hiện ở cổng khách SVN Connect';
