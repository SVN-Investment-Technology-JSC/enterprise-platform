-- 0069: trả lời đúng MỘT ảnh/tệp của một tin (như Zalo: trả lời một ảnh trong album) cho chat nội bộ và SVN Connect.
-- * `reply_to_attachment_id`: ảnh/tệp của tin `reply_to_id` mà tin trả lời trích (ảnh thu nhỏ + "Ảnh 3/6" trong trích dẫn, bấm vào thì nháy
--   đúng ảnh đó). NULL = trả lời cả tin (trích dẫn lấy ảnh đầu), cũng là giá trị của mọi tin cũ.
-- * Không đặt khoá ngoại: tệp chỉ bị xoá khi tin gốc bị thu hồi (trích dẫn đã hiện "thu hồi", không hiện ảnh) hoặc khi xoá cả hội thoại;
--   khỏi phải thêm chỉ mục và khoá bảng tệp lúc thêm cột. Máy chủ kiểm tệp thuộc đúng tin được trả lời trước khi ghi.
-- Chỉ thêm cột có thể rỗng, không giá trị mặc định (chỉ đổi danh mục, không viết lại bảng); chạy lại nhiều lần vẫn an toàn; api cũ không ghi
-- cột này (để NULL). Chạy TRƯỚC khi đưa api mới lên (api mới chưa thấy cột thì vẫn chạy, chỉ không lưu được ảnh đã chọn).
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE chat_schema.messages ADD COLUMN IF NOT EXISTS reply_to_attachment_id uuid;
COMMENT ON COLUMN chat_schema.messages.reply_to_attachment_id IS 'Ảnh/tệp (chat_schema.attachments.id) của tin reply_to_id mà tin này trả lời; null = trả lời cả tin';

ALTER TABLE connect_schema.messages ADD COLUMN IF NOT EXISTS reply_to_attachment_id uuid;
COMMENT ON COLUMN connect_schema.messages.reply_to_attachment_id IS 'Ảnh/tệp (connect_schema.attachments.id) của tin reply_to_id mà tin này trả lời; null = trả lời cả tin';
