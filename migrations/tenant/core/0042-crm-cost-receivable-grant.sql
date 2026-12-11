-- 0042: cấp sẵn quyền xem giá vốn (`crm.quote.cost.read`) và công nợ (`crm.receivable.read`) cho những vai trò/người dùng đang làm được các việc
-- mà trước đây dựa vào việc API Bán hàng không kiểm hai quyền này. Từ nay API che giá vốn/lợi nhuận và công nợ với người không có quyền riêng:
--   * người lập đơn bán (`crm.order.write`) thấy giá vốn dòng đơn: cấp `crm.quote.cost.read`;
--   * người xem báo cáo (`crm.report.read`) thấy lợi nhuận và công nợ trong báo cáo: cấp `crm.quote.cost.read` và `crm.receivable.read`.
-- Gói quyền đã có `crm.quote.write`/`approve` hay `crm.manage` đã bao hàm sẵn `crm.quote.cost.read`; `crm.manage` bao hàm cả công nợ.
-- Quản trị tenant tự gỡ ở màn Phân quyền với vai không nên thấy các dữ liệu này. Chạy lại chỉ thêm dòng còn thiếu.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

INSERT INTO core_schema.permission_actions(permission_id, action_key)
SELECT DISTINCT pa.permission_id, 'crm.quote.cost.read'
  FROM core_schema.permission_actions pa
 WHERE pa.action_key IN ('crm.order.write', 'crm.report.read')
ON CONFLICT DO NOTHING;

INSERT INTO core_schema.permission_actions(permission_id, action_key)
SELECT DISTINCT pa.permission_id, 'crm.receivable.read'
  FROM core_schema.permission_actions pa
 WHERE pa.action_key = 'crm.report.read'
ON CONFLICT DO NOTHING;

INSERT INTO core_schema.user_permission_grants(user_id, action_key, granted_by)
SELECT DISTINCT g.user_id, 'crm.quote.cost.read', NULL::uuid
  FROM core_schema.user_permission_grants g
 WHERE g.action_key IN ('crm.order.write', 'crm.report.read')
ON CONFLICT DO NOTHING;

INSERT INTO core_schema.user_permission_grants(user_id, action_key, granted_by)
SELECT DISTINCT g.user_id, 'crm.receivable.read', NULL::uuid
  FROM core_schema.user_permission_grants g
 WHERE g.action_key = 'crm.report.read'
ON CONFLICT DO NOTHING;
