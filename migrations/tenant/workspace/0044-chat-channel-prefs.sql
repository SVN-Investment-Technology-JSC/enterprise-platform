-- Tuỳ chọn cuộc trò chuyện RIÊNG của từng người trong hộp thư trao đổi công việc (tab "Công việc" của khung chat):
-- ghim, tắt thông báo (có thể có hạn), đánh dấu chưa đọc, ẩn, xoá hội thoại phía mình. Không ảnh hưởng người khác.
--  · Bảng mới, không đụng dữ liệu cũ; thiếu dòng nghĩa là "mặc định" (không ghim, không tắt, không ẩn).
--  · Bản app cũ không đọc bảng này nên chạy migration trước deploy app là an toàn; bản app mới chịu được
--    bảng chưa có (lỗi 42P01) bằng cách bỏ qua tuỳ chọn.
--  · `hidden_at`: ẩn khỏi hộp thư cho tới khi có tin MỚI hơn mốc này.
--  · `cleared_at`: "xoá hội thoại" phía mình; tin cũ hơn mốc này không còn hiện với người đó (tin vẫn còn với người khác).
--  · `muted` + `muted_until`: tắt thông báo; `muted_until` rỗng là tắt vô thời hạn, hết hạn thì tự bật lại (suy ra khi đọc).
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS workspace_schema.chat_channel_prefs (
    channel_id    UUID NOT NULL REFERENCES workspace_schema.chat_channels(id) ON DELETE CASCADE,
    user_id       UUID NOT NULL,
    pinned_at     TIMESTAMPTZ,
    muted         BOOLEAN NOT NULL DEFAULT false,
    muted_until   TIMESTAMPTZ,
    marked_unread BOOLEAN NOT NULL DEFAULT false,
    hidden_at     TIMESTAMPTZ,
    cleared_at    TIMESTAMPTZ,
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),

    PRIMARY KEY (channel_id, user_id)
);

-- Tra theo người dùng (hộp thư gộp tuỳ chọn của một người cho cả trang kênh).
CREATE INDEX IF NOT EXISTS idx_chat_channel_prefs_user
    ON workspace_schema.chat_channel_prefs (user_id);
