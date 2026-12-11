SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

-- Cho người viết sửa lại ý kiến / trao đổi của chính mình trên đơn từ; giao diện hiện nhãn "đã sửa".
ALTER TABLE hrm_schema.request_comments
  ADD COLUMN IF NOT EXISTS edited_at timestamptz;

COMMENT ON COLUMN hrm_schema.request_comments.edited_at IS 'Lần sửa nội dung gần nhất bởi chính người viết; NULL = chưa sửa';
