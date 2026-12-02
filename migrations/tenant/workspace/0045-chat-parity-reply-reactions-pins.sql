-- 0045: trao đổi công việc của Workspace ngang chat nội bộ ở cấp TIN NHẮN: trả lời (trích dẫn) đúng một tin, thả cảm xúc,
-- ghim tin ở đầu luồng.
--  · `chat_messages.quoted_message_id`: tin được trích dẫn khi "Trả lời" (kiểu Zalo). Khác `parent_id` (luồng trả lời tối đa hai cấp
--    của Workspace): tin trả lời một câu trả lời vẫn gắn `parent_id` vào tin gốc, còn dòng trích luôn trỏ đúng tin được bấm "Trả lời".
--    SET NULL: dòng xoá cứng (cả kênh bị xoá kéo theo) không làm hỏng tin trích; tin xoá MỀM vẫn còn dòng nên hiện "đã xoá".
--  · `chat_message_reactions`: mỗi người một cảm xúc cho một tin (đổi cảm xúc thì ghi đè), giống `chat_schema.reactions` của chat nội bộ.
--  · `chat_pinned_messages`: tin ghim của cả luồng (mọi người trong luồng đều thấy); tối đa số tin do ứng dụng giới hạn.
-- Chỉ thêm cột/bảng mới, chạy lại nhiều lần vẫn an toàn. Bản app cũ không đọc những thứ này nên chạy migration trước deploy là an toàn;
-- bản app mới chịu được khi chưa có (lỗi 42703/42P01) bằng cách bỏ qua trích dẫn, cảm xúc và ghim.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE workspace_schema.chat_messages
    ADD COLUMN IF NOT EXISTS quoted_message_id UUID
        REFERENCES workspace_schema.chat_messages(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_chat_messages_quoted
    ON workspace_schema.chat_messages (quoted_message_id)
    WHERE quoted_message_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS workspace_schema.chat_message_reactions (
    message_id UUID NOT NULL REFERENCES workspace_schema.chat_messages(id) ON DELETE CASCADE,
    user_id    UUID NOT NULL,
    reaction   VARCHAR(16) NOT NULL CHECK (reaction IN ('like', 'love', 'haha', 'wow', 'sad', 'angry')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),

    PRIMARY KEY (message_id, user_id)
);

CREATE TABLE IF NOT EXISTS workspace_schema.chat_pinned_messages (
    message_id UUID PRIMARY KEY REFERENCES workspace_schema.chat_messages(id) ON DELETE CASCADE,
    channel_id UUID NOT NULL REFERENCES workspace_schema.chat_channels(id) ON DELETE CASCADE,
    pinned_by  UUID NOT NULL,
    pinned_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Tin ghim của một luồng, mới ghim trước.
CREATE INDEX IF NOT EXISTS idx_chat_pinned_messages_channel
    ON workspace_schema.chat_pinned_messages (channel_id, pinned_at DESC);
