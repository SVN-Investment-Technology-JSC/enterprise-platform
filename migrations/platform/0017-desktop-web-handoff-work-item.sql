-- Trợ lý máy tính: cho phép thêm một đường dẫn đích của phiên web trợ lý, trang chi tiết công việc ở app module Dự án & Công việc
-- (/modules/workspace/desktop/cong-viec/<mã>), cạnh /desktop/chat và màn xử lý hồ sơ quy trình. Chỉ nới ràng buộc CHECK của
-- `next_path`: mọi dòng cũ vẫn hợp lệ (bảng chỉ chứa mã sống 60 giây). Không đổi cột hay dữ liệu.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE identity_schema.desktop_web_handoffs DROP CONSTRAINT IF EXISTS desktop_web_handoffs_next_path_check;
ALTER TABLE identity_schema.desktop_web_handoffs
  ADD CONSTRAINT desktop_web_handoffs_next_path_check CHECK (
    next_path LIKE '/desktop/chat%'
    OR next_path LIKE '/modules/procedure/desktop/xu-ly/%'
    OR next_path LIKE '/modules/workspace/desktop/cong-viec/%'
  );
