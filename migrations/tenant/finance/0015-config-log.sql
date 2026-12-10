-- Nhật ký thay đổi cấu hình tiền của Tài chính: ai đổi gì, từ giá trị nào sang giá trị nào, lúc nào.
-- Ghi cho: khoá sổ, tự duyệt, bắt buộc phân bổ, mặc định phiếu từ quy trình, gán quy trình duyệt theo loại phiếu, và các thay đổi
-- tài khoản nhạy cảm (số dư đầu kỳ, ngày bắt đầu, cho phép số âm, ngừng sử dụng). Chỉ thêm bảng mới; bản app cũ bỏ qua.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS finance_schema.config_log (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL,
    -- 'settings' | 'approval_binding' | 'account'
    scope VARCHAR(40) NOT NULL,
    -- Đối tượng bị đổi: khoá cấu hình, loại phiếu hoặc id tài khoản.
    subject VARCHAR(120) NOT NULL,
    before_data JSONB,
    after_data JSONB,
    actor_id UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS finance_config_log_tenant_idx
    ON finance_schema.config_log (tenant_id, created_at DESC);
