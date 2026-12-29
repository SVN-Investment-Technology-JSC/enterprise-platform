-- Kho tuỳ chọn RIÊNG của từng người dùng trong Workspace (mỗi người một dòng cho mỗi khoá), để tuỳ chỉnh giao diện theo
-- người dùng sang máy, trình duyệt và app khác thay vì chỉ nằm trong localStorage của một trình duyệt. Khoá đầu tiên:
-- `project-tabs` (tab Danh sách dự án đã tuỳ chỉnh: bật / tắt, thứ tự, tab tự tạo kèm điều kiện lọc).
--  · Bảng mới, không đụng dữ liệu cũ; thiếu dòng nghĩa là "chưa tuỳ chỉnh" (web chuyển bản localStorage cũ lên một lần).
--  · Chạy lại được: CREATE ... IF NOT EXISTS.
--  · Bản app cũ không đọc bảng này nên chạy migration trước deploy app là an toàn; bản app mới gặp bảng chưa có (42P01)
--    thì báo "đang khởi tạo" (503) và web dùng tiếp bản trên máy.
--  · Chỉ là tuỳ chọn hiển thị của chính người đó, không cấp quyền gì. Server chỉ đọc / ghi dòng của người gọi (user_id lấy
--    từ phiên đăng nhập, không nhận từ request) và kiểm dạng, cỡ của giá trị trước khi lưu.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS workspace_schema.user_settings (
    user_id     UUID NOT NULL,
    setting_key TEXT NOT NULL CHECK (char_length(setting_key) BETWEEN 1 AND 64),
    value       JSONB NOT NULL,
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),

    PRIMARY KEY (user_id, setting_key)
);
