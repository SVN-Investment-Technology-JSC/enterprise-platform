-- Họp bằng link: cho phép KHÁCH (người ngoài, không có tài khoản) vào họp qua trình duyệt. Mặc định tắt; người tạo bật khi tạo link
-- hoặc bật/tắt sau ở "Cuộc họp của tôi" (docs/meeting-link-api.md, mục "Khách"). Chạy lại được; DB chưa có bảng cuộc họp (0037) thì bỏ qua.
DO $$
BEGIN
  IF to_regclass('chat_schema.meetings') IS NOT NULL THEN
    ALTER TABLE chat_schema.meetings ADD COLUMN IF NOT EXISTS allow_guests boolean NOT NULL DEFAULT false;
    COMMENT ON COLUMN chat_schema.meetings.allow_guests IS 'true: người ngoài không có tài khoản được vào họp bằng link khách (kèm mã công ty)';
  END IF;
END $$;
