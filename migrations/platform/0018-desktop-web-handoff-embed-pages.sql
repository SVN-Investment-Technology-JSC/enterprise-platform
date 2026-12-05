-- Trợ lý máy tính: khung xử lý chung mở đúng trang của web (phân hệ /modules/<m>…, lịch /calendar, ứng dụng /applications) ở chế độ
-- nhúng sau khi đổi mã phiên web, để mọi loại thông báo xử lý được ngay trong trợ lý. Máy chủ chỉ nhận các trang này khi có `desktop=1`
-- (safeDesktopNext). Chỉ nới ràng buộc CHECK của `next_path`: mọi dòng cũ vẫn hợp lệ (bảng chỉ chứa mã sống 60 giây). Không đổi cột hay dữ liệu.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE identity_schema.desktop_web_handoffs DROP CONSTRAINT IF EXISTS desktop_web_handoffs_next_path_check;
ALTER TABLE identity_schema.desktop_web_handoffs
  ADD CONSTRAINT desktop_web_handoffs_next_path_check CHECK (
    next_path LIKE '/desktop/chat%'
    OR next_path LIKE '/modules/procedure/desktop/xu-ly/%'
    OR next_path LIKE '/modules/workspace/desktop/cong-viec/%'
    OR next_path LIKE '/modules/%desktop=1%'
    OR next_path LIKE '/calendar?%desktop=1%'
    OR next_path LIKE '/applications?%desktop=1%'
  );
