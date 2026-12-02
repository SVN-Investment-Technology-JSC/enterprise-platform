-- 0027: chat nội bộ — cuộc chung toàn công ty cũng có ảnh đại diện (người có quyền `core.chat.company.manage` đặt).
-- Ràng buộc cũ (0019) chỉ cho nhóm có `avatar_attachment_id`; nới cho cả cuộc chung ('company'). Chat 1-1 vẫn không có ảnh.
-- Chỉ nới ràng buộc (không đổi dữ liệu); chạy lại nhiều lần vẫn an toàn (chỉ thay khi ràng buộc hiện tại chưa gồm 'company').
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

DO $$
DECLARE
  current_definition text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO current_definition
    FROM pg_constraint
   WHERE conname = 'ck_chat_conversations_avatar'
     AND conrelid = 'chat_schema.conversations'::regclass;

  IF current_definition IS NULL OR current_definition NOT LIKE '%company%' THEN
    IF current_definition IS NOT NULL THEN
      ALTER TABLE chat_schema.conversations DROP CONSTRAINT ck_chat_conversations_avatar;
    END IF;
    ALTER TABLE chat_schema.conversations
      ADD CONSTRAINT ck_chat_conversations_avatar
      CHECK ((avatar_attachment_id IS NULL OR kind IN ('group', 'company')) AND (avatar_version IS NULL OR avatar_version > 0));
  END IF;
END
$$;
