-- 0074: SVN Connect theo mẫu khách hàng — THAO TÁC TIN NHẮN (mẫu màn 12 "Nhấn giữ tin nhắn", màn 7 "gõ / để chèn mẫu").
-- * `saved_messages`: "⭐ Lưu tin nhắn" theo TỪNG người (khách hoặc nhân viên), xem lại ở màn "Tin nhắn đã lưu".
-- * `message_hides`: "🗑 Xoá với tôi": tin chỉ ẩn với chính người đó; người khác vẫn thấy đủ.
-- * `quick_replies`: mẫu trả lời nhanh của nhân viên (`shared` dùng chung cả công ty, `personal` của riêng một người); xoá mềm.
-- * Cột cấu hình ở `settings`: thời hạn thu hồi (mặc định 15 phút, 0 = không giới hạn) và các hạn mức (mẫu riêng, mẫu chung, tin đã lưu).
-- "Đánh dấu chưa đọc từ tin này" dùng lại `reads.last_read_seq` + `conversation_prefs.marked_unread` (không thêm cột).
-- Chỉ thêm bảng mới và cột có mặc định; chạy lại nhiều lần vẫn an toàn; api cũ không đọc các bảng/cột mới, api mới tự kiểm bảng đã có chưa.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS connect_schema.saved_messages (
  participant_type varchar(8) NOT NULL CHECK (participant_type IN ('staff', 'customer')),
  participant_id uuid NOT NULL,
  message_id uuid NOT NULL REFERENCES connect_schema.messages(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES connect_schema.conversations(id) ON DELETE CASCADE,
  saved_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (participant_type, participant_id, message_id)
);
COMMENT ON TABLE connect_schema.saved_messages IS 'Tin nhắn đã lưu của từng người (khách/nhân viên); chỉ người lưu thấy';
CREATE INDEX IF NOT EXISTS saved_messages_owner_idx ON connect_schema.saved_messages(participant_type, participant_id, saved_at DESC, message_id DESC);
CREATE INDEX IF NOT EXISTS saved_messages_message_idx ON connect_schema.saved_messages(message_id);

CREATE TABLE IF NOT EXISTS connect_schema.message_hides (
  participant_type varchar(8) NOT NULL CHECK (participant_type IN ('staff', 'customer')),
  participant_id uuid NOT NULL,
  message_id uuid NOT NULL REFERENCES connect_schema.messages(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES connect_schema.conversations(id) ON DELETE CASCADE,
  hidden_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (message_id, participant_type, participant_id)
);
COMMENT ON TABLE connect_schema.message_hides IS 'Xoá với tôi: tin chỉ ẩn với người này';
CREATE INDEX IF NOT EXISTS message_hides_owner_idx ON connect_schema.message_hides(participant_type, participant_id, conversation_id);

CREATE TABLE IF NOT EXISTS connect_schema.quick_replies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scope varchar(8) NOT NULL CHECK (scope IN ('shared', 'personal')),
  owner_user_id uuid,
  title varchar(80) NOT NULL,
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
  shortcut varchar(30),
  created_by uuid,
  updated_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CHECK ((scope = 'personal') = (owner_user_id IS NOT NULL))
);
COMMENT ON TABLE connect_schema.quick_replies IS 'Mẫu trả lời nhanh của nhân viên ("/" trong khung chat với khách): shared = cả công ty, personal = của owner_user_id';
CREATE INDEX IF NOT EXISTS quick_replies_scope_idx ON connect_schema.quick_replies(scope, owner_user_id) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS quick_replies_shared_shortcut_idx ON connect_schema.quick_replies(shortcut) WHERE scope = 'shared' AND deleted_at IS NULL AND shortcut IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS quick_replies_personal_shortcut_idx ON connect_schema.quick_replies(owner_user_id, shortcut) WHERE scope = 'personal' AND deleted_at IS NULL AND shortcut IS NOT NULL;

ALTER TABLE connect_schema.settings ADD COLUMN IF NOT EXISTS recall_window_minutes integer NOT NULL DEFAULT 15;
ALTER TABLE connect_schema.settings ADD COLUMN IF NOT EXISTS quick_reply_personal_max integer NOT NULL DEFAULT 100;
ALTER TABLE connect_schema.settings ADD COLUMN IF NOT EXISTS quick_reply_shared_max integer NOT NULL DEFAULT 300;
ALTER TABLE connect_schema.settings ADD COLUMN IF NOT EXISTS saved_messages_max integer NOT NULL DEFAULT 1000;
COMMENT ON COLUMN connect_schema.settings.recall_window_minutes IS 'Thu hồi tin trong bao nhiêu phút sau khi gửi (0 = không giới hạn); nhân viên có quyền connect.message.recall_late thì không bị giới hạn';
COMMENT ON COLUMN connect_schema.settings.quick_reply_personal_max IS 'Số mẫu trả lời nhanh riêng tối đa mỗi nhân viên';
COMMENT ON COLUMN connect_schema.settings.quick_reply_shared_max IS 'Số mẫu trả lời nhanh dùng chung tối đa của công ty';
COMMENT ON COLUMN connect_schema.settings.saved_messages_max IS 'Số tin đã lưu tối đa mỗi người';
