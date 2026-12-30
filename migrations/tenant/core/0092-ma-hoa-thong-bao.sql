-- 0092: mã hoá khi lưu cho THÔNG BÁO (chuông `notification_schema.notifications`, sự kiện đồng bộ `notification_events`, hộp thông báo của trợ lý
-- máy tính `core_schema.desktop_notices`), tiếp theo 0090/0091. Xem docs/ma-hoa-tin-nhan.md.
-- Bản mã dài hơn bản rõ: nới `notifications.title` varchar(240) và `desktop_notices.title/.body` varchar(300/600) sang text (đổi kiểu
-- varchar → text không ghi lại bảng, không dựng lại chỉ mục). Ứng dụng vẫn cắt bản rõ như cũ trước khi mã hoá.
-- Chạy lại nhiều lần vẫn an toàn. Không gán quyền.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

DO $$
DECLARE
  item record;
BEGIN
  FOR item IN
    SELECT * FROM (VALUES
      ('notification_schema.notifications', 'title'),
      ('core_schema.desktop_notices', 'title'),
      ('core_schema.desktop_notices', 'body')
    ) AS t(rel, col)
  LOOP
    IF to_regclass(item.rel) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE %s ALTER COLUMN %I TYPE text', item.rel, item.col);
    END IF;
  END LOOP;
END $$;
