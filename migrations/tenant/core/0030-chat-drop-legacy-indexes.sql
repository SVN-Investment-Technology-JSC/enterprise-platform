-- 0030: gỡ hai chỉ mục của chat nội bộ mà mã mới (sau 0029) không còn dựa vào:
--  · `uq_chat_messages_client`: chống gửi trùng nay do bảng `message_client_keys` (0029) đảm nhiệm; tin mới ghi `client_id = NULL`.
--    Mã mới vẫn tra tin cũ theo `client_id` nhưng chỉ trong 2 ngày gần nhất (dùng chỉ mục theo cuộc + thời gian).
--  · `idx_chat_messages_links`: thay bằng `idx_chat_messages_has_link` (0029) theo cột `has_link`.
-- Chỉ chạy sau 0029 (đúng thứ tự file). Quay lại bản app CŨ sau file này vẫn chạy nhưng mất bảo đảm duy nhất cho `client_id`
-- (gửi trùng do mạng chập chờn có thể tạo tin kép) và mục "Liên kết" chậm hơn. Cột `client_id` vẫn giữ nguyên (bỏ ở đợt sau).
-- DROP INDEX chỉ cần khoá ngắn; chạy lại nhiều lần vẫn an toàn.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

DROP INDEX IF EXISTS chat_schema.uq_chat_messages_client;
DROP INDEX IF EXISTS chat_schema.idx_chat_messages_links;
