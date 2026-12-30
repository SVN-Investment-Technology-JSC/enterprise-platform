-- 0091: mã hoá khi lưu cho TOẠ ĐỘ chia sẻ vị trí (chat nội bộ và ERP Connect), tiếp theo 0090. Xem docs/ma-hoa-tin-nhan.md.
-- * `location_points.coords text`: bản mã của {lat,lng,accuracy}; khi mã hoá, `lat`/`lng`/`accuracy` để NULL nên bỏ NOT NULL của hai cột
--   toạ độ (CHECK phạm vi cũ vẫn đúng với NULL) và thêm CHECK "có toạ độ bản rõ hoặc bản mã" (NOT VALID: không quét bảng cũ).
--   `location_meta` (jsonb) không cần đổi kiểu: toạ độ + nhãn nằm ở khoá `sealed`.
-- * `message_encryption_jobs.last_key text`: con trỏ của job cho bảng có khoá ghép (`location_points`: message_id, seq) hoặc khoá không phải
--   uuid (vd `desktop_notices.seq`); JSON mảng giá trị khoá. `last_id` giữ cho khoá uuid như cũ.
-- Chạy lại nhiều lần vẫn an toàn. Không gán quyền.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

ALTER TABLE core_schema.message_encryption_jobs ADD COLUMN IF NOT EXISTS last_key text;
ALTER TABLE core_schema.message_encryption_jobs ALTER COLUMN target TYPE varchar(96);

DO $$
DECLARE
  item record;
BEGIN
  FOR item IN
    SELECT * FROM (VALUES
      ('chat_schema.location_points', 'ck_chat_location_points_coords'),
      ('connect_schema.location_points', 'ck_connect_location_points_coords')
    ) AS t(rel, check_name)
  LOOP
    CONTINUE WHEN to_regclass(item.rel) IS NULL;
    EXECUTE format('ALTER TABLE %s ADD COLUMN IF NOT EXISTS coords text', item.rel);
    EXECUTE format('ALTER TABLE %s ALTER COLUMN lat DROP NOT NULL', item.rel);
    EXECUTE format('ALTER TABLE %s ALTER COLUMN lng DROP NOT NULL', item.rel);
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = item.rel::regclass AND conname = item.check_name) THEN
      EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I CHECK (coords IS NOT NULL OR (lat IS NOT NULL AND lng IS NOT NULL)) NOT VALID', item.rel, item.check_name);
    END IF;
  END LOOP;
END $$;
