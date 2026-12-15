-- 0055: Danh sách "Người điều chỉnh lịch điều xe (đã duyệt)" trong cấu hình luồng xe của Lịch biểu (cùng bảng với người duyệt, người nhận thông báo).
-- Chỉ thêm một cột vào calendar_fleet_settings (0053); không đụng 0053/0054, không gán quyền; chạy lại nhiều lần vẫn an toàn.
-- Chưa chạy migration này thì code vẫn chạy: danh sách người điều chỉnh coi như rỗng (dự phòng theo quyền cũ) và không lưu được.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE core_schema.calendar_fleet_settings
    ADD COLUMN IF NOT EXISTS adjuster_user_ids JSONB NOT NULL DEFAULT '[]'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'core_schema.calendar_fleet_settings'::regclass AND conname = 'ck_calendar_fleet_settings_adjusters'
  ) THEN
    ALTER TABLE core_schema.calendar_fleet_settings
      ADD CONSTRAINT ck_calendar_fleet_settings_adjusters CHECK (jsonb_typeof(adjuster_user_ids) = 'array');
  END IF;
END $$;
