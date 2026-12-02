-- Tên gợi nhớ RIÊNG của từng người cho cuộc trao đổi công việc (tab "Công việc" của khung chat). Chỉ người đặt thấy; tên
-- công việc thật không đổi. Thêm cột `alias` vào bảng tuỳ chọn riêng của kênh (migration 0044); null là chưa đặt.
--  · Chỉ thêm cột, chạy lại nhiều lần vẫn an toàn. Bản app cũ không đọc cột này; bản app mới đọc bằng to_jsonb nên chịu được
--    cột chưa có (không có tên gợi nhớ), còn đặt tên thì trả lỗi 503 tiếng Việt.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE workspace_schema.chat_channel_prefs
    ADD COLUMN IF NOT EXISTS alias TEXT;

ALTER TABLE workspace_schema.chat_channel_prefs
    DROP CONSTRAINT IF EXISTS chat_channel_prefs_alias_length;
ALTER TABLE workspace_schema.chat_channel_prefs
    ADD CONSTRAINT chat_channel_prefs_alias_length CHECK (alias IS NULL OR char_length(alias) BETWEEN 1 AND 100);
