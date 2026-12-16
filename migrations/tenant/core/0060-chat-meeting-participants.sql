-- Họp trực tuyến: giờ kết thúc và NGƯỜI THAM GIA của cuộc họp bằng link (docs/meeting-link-api.md, mục "Người tham gia").
-- Người tạo là chủ phòng (chat_schema.meetings.created_by), không nằm trong bảng này; người được mời thấy cuộc họp trong danh sách của mình
-- và nhận thông báo "mời bạn họp trực tuyến". Chạy lại được (IF NOT EXISTS); bản app cũ không đọc cột/bảng mới nên vẫn chạy.
-- DB chưa có bảng cuộc họp (0037) thì bỏ qua, như 0046.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

DO $$
BEGIN
  IF to_regclass('chat_schema.meetings') IS NULL THEN
    RETURN;
  END IF;

  ALTER TABLE chat_schema.meetings ADD COLUMN IF NOT EXISTS end_at timestamptz;
  COMMENT ON COLUMN chat_schema.meetings.end_at IS 'Giờ kết thúc dự kiến (chỉ để hiển thị/thông báo); NULL = không đặt. Có cả hai thì phải sau scheduled_at';
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_chat_meetings_end_after_start') THEN
    ALTER TABLE chat_schema.meetings
      ADD CONSTRAINT ck_chat_meetings_end_after_start CHECK (end_at IS NULL OR scheduled_at IS NULL OR end_at > scheduled_at);
  END IF;

  CREATE TABLE IF NOT EXISTS chat_schema.meeting_participants (
    meeting_id uuid NOT NULL REFERENCES chat_schema.meetings(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES core_schema.users(id) ON DELETE CASCADE,
    added_by uuid NOT NULL,
    added_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT pk_chat_meeting_participants PRIMARY KEY (meeting_id, user_id)
  );
  COMMENT ON TABLE chat_schema.meeting_participants IS 'Người được mời vào cuộc họp bằng link (không gồm người tạo)';

  -- "Cuộc họp tôi được mời": tra theo người.
  CREATE INDEX IF NOT EXISTS ix_chat_meeting_participants_user ON chat_schema.meeting_participants (user_id, meeting_id);
END $$;
