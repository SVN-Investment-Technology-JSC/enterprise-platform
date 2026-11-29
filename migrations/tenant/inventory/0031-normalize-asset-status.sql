SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

-- Chuẩn hoá trạng thái thiết bị về khoá enum (OPERATING, STOPPED, MAINTENANCE, DISPOSED).
-- Dữ liệu cũ có nhãn tiếng Việt ('Đang vận hành'...) khiến HRM chỉ cấp phát được phần nhỏ thiết bị.
-- Idempotent: chạy lại không đổi gì (chỉ đụng dòng còn nhãn tiếng Việt). Mã app đã đọc/lọc được cả hai dạng,
-- nên chạy migration này là bước dọn dữ liệu, không bắt buộc cho việc cấp phát.
UPDATE inventory_schema.materials
   SET status = CASE
         WHEN lower(btrim(status)) IN ('đang vận hành', 'dang van hanh', 'vận hành', 'đang hoạt động', 'hoạt động', 'đang sử dụng') THEN 'OPERATING'
         WHEN lower(btrim(status)) IN ('đang dừng', 'dang dung', 'ngừng hoạt động', 'tạm dừng') THEN 'STOPPED'
         WHEN lower(btrim(status)) IN ('đang bảo trì', 'dang bao tri', 'bảo trì', 'đang sửa chữa') THEN 'MAINTENANCE'
         WHEN lower(btrim(status)) IN ('đã thanh lý', 'da thanh ly', 'thanh lý') THEN 'DISPOSED'
       END
 WHERE kind = 'ASSET'
   AND status IS NOT NULL
   AND status NOT IN ('OPERATING', 'STOPPED', 'MAINTENANCE', 'DISPOSED')
   AND lower(btrim(status)) IN (
         'đang vận hành', 'dang van hanh', 'vận hành', 'đang hoạt động', 'hoạt động', 'đang sử dụng',
         'đang dừng', 'dang dung', 'ngừng hoạt động', 'tạm dừng',
         'đang bảo trì', 'dang bao tri', 'bảo trì', 'đang sửa chữa',
         'đã thanh lý', 'da thanh ly', 'thanh lý');

DO $$
BEGIN
  IF to_regclass('inventory_schema.assets') IS NOT NULL THEN
    UPDATE inventory_schema.assets
       SET status = CASE
             WHEN lower(btrim(status)) IN ('đang vận hành', 'dang van hanh', 'vận hành', 'đang hoạt động', 'hoạt động', 'đang sử dụng') THEN 'OPERATING'
             WHEN lower(btrim(status)) IN ('đang dừng', 'dang dung', 'ngừng hoạt động', 'tạm dừng') THEN 'STOPPED'
             WHEN lower(btrim(status)) IN ('đang bảo trì', 'dang bao tri', 'bảo trì', 'đang sửa chữa') THEN 'MAINTENANCE'
             WHEN lower(btrim(status)) IN ('đã thanh lý', 'da thanh ly', 'thanh lý') THEN 'DISPOSED'
           END
     WHERE status IS NOT NULL
       AND status NOT IN ('OPERATING', 'STOPPED', 'MAINTENANCE', 'DISPOSED')
       AND lower(btrim(status)) IN (
             'đang vận hành', 'dang van hanh', 'vận hành', 'đang hoạt động', 'hoạt động', 'đang sử dụng',
             'đang dừng', 'dang dung', 'ngừng hoạt động', 'tạm dừng',
             'đang bảo trì', 'dang bao tri', 'bảo trì', 'đang sửa chữa',
             'đã thanh lý', 'da thanh ly', 'thanh lý');
  END IF;
END $$;
