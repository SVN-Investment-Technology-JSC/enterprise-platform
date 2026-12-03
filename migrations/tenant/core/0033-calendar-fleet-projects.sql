-- 0033: Lịch điều xe gán được nhiều dự án, và hiện trên tab "Lịch" như một nguồn tự động ("Điều xe").
-- `projects` là bản chụp [{ id, code, name }] do giao diện gửi lên (dự án nằm ở Workspace; core không đọc bảng của phân hệ khác),
-- chỉ để lưu trữ và hiển thị, không liên kết ràng buộc. Nguồn "DISPATCH" thêm vào bảng cấu hình nguồn tự động (bật/tắt, màu).
-- Chỉ thêm cột/dòng mới và nới ràng buộc; chạy lại nhiều lần vẫn an toàn.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE core_schema.calendar_dispatches
    ADD COLUMN IF NOT EXISTS projects JSONB NOT NULL DEFAULT '[]'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'core_schema.calendar_dispatches'::regclass AND conname = 'ck_calendar_dispatches_projects'
  ) THEN
    ALTER TABLE core_schema.calendar_dispatches
      ADD CONSTRAINT ck_calendar_dispatches_projects CHECK (jsonb_typeof(projects) = 'array');
  END IF;
END $$;

-- Nới ràng buộc nguồn tự động để có thêm 'DISPATCH' (tên ràng buộc cũ do hệ thống đặt, nên tra theo nội dung).
DO $$
DECLARE
  existing text;
BEGIN
  FOR existing IN
    SELECT conname FROM pg_constraint
     WHERE conrelid = 'core_schema.calendar_feed_settings'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%LEAVE%'
  LOOP
    EXECUTE format('ALTER TABLE core_schema.calendar_feed_settings DROP CONSTRAINT %I', existing);
  END LOOP;
  ALTER TABLE core_schema.calendar_feed_settings
    ADD CONSTRAINT ck_calendar_feed_source CHECK (source IN ('LEAVE', 'TRIP', 'BIRTHDAY', 'HOLIDAY', 'DISPATCH'));
END $$;

INSERT INTO core_schema.calendar_feed_settings (source, enabled, color) VALUES ('DISPATCH', true, '#14b8a6')
ON CONFLICT DO NOTHING;
