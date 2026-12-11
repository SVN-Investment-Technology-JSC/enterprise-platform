-- Nhãn dán trong chat. Tin nhãn dán vẫn là tin loại 'text' (nhắn, trả lời, thông báo, đếm chưa đọc chạy như cũ; bản app cũ thấy chữ dự phòng
-- "[Nhãn dán]" trong `body`); `sticker_id` là id nhãn dán (vd noto-1f600), máy chủ kiểm với danh sách của contracts-chat trước khi ghi.
-- Chỉ thêm cột mới, không đổi dữ liệu cũ; chạy lại được.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE chat_schema.messages ADD COLUMN IF NOT EXISTS sticker_id text;
COMMENT ON COLUMN chat_schema.messages.sticker_id IS 'Id nhãn dán của tin nhãn dán (noto-<mã điểm hex>); null với tin thường';
