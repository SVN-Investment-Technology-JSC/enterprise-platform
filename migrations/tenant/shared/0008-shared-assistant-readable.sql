-- Cờ "Trợ lý được đọc" trên thư mục của kho tài liệu công ty: quản trị kho đánh dấu thư mục nào Trợ lý Savina
-- được đọc sẵn (cả thư mục con, chỉ tài liệu độ mật Nội bộ) qua route nội bộ `/v1/internal/assistant-index/*`.
-- Thư mục cũ mặc định tắt, nên Trợ lý không đọc thêm gì cho tới khi có người bật.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE shared_schema.folders
    ADD COLUMN IF NOT EXISTS assistant_readable BOOLEAN NOT NULL DEFAULT false;
