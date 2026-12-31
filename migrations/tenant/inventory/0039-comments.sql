SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

-- Trao đổi và ý kiến trên chứng từ Kho: phiếu kho (kể cả phiếu yêu cầu xuất), đề xuất vật tư, đơn mua.
-- Mỗi ý kiến là một dòng, chỉ ghi thêm. `target_id` trỏ tới chứng từ theo `target_type`, không có khoá ngoại vì
-- ba loại nằm ở ba bảng khác nhau; service kiểm chứng từ tồn tại trước khi ghi. `author_name` lưu tên lúc gửi để
-- danh sách không phải hỏi lại danh bạ.
CREATE TABLE IF NOT EXISTS inventory_schema.document_comments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    target_type VARCHAR(30) NOT NULL
        CHECK (target_type IN ('stock_document', 'material_proposal', 'purchase_order', 'issue_request')),
    target_id UUID NOT NULL,
    author_id UUID NOT NULL,
    author_name VARCHAR(200) NOT NULL,
    body TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_document_comments_target
    ON inventory_schema.document_comments (target_type, target_id, created_at, id);
