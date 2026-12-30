-- Quy trình bán hàng cấu hình theo công ty (Cấu hình → Quy trình bán hàng). Mọi thiết lập nằm ở `crm_schema.settings`; file
-- này chỉ mở chỗ lưu dữ liệu phát sinh, công ty không bật thì không có dòng nào:
-- - `business_plan_lines.kind`: loại chi phí của PAKD do công ty tự đặt (ví dụ "Chi phí đối ngoại") nên bỏ danh sách cố định,
--   chỉ kiểm dạng mã. Bốn mã cũ giữ nguyên, dữ liệu cũ không đổi.
-- - `contract_step_completions`: các bước chuẩn bị hợp đồng (ví dụ "Thống nhất hợp đồng mẫu") đã xong, ai làm, lúc nào.
-- - `contracts.signer_*`: người ký phía công ty và căn cứ uỷ quyền, ghi lúc xác nhận.
-- Idempotent: chạy lại không lỗi.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE crm_schema.business_plan_lines DROP CONSTRAINT IF EXISTS ck_crm_business_plan_lines_kind;
ALTER TABLE crm_schema.business_plan_lines
    ADD CONSTRAINT ck_crm_business_plan_lines_kind CHECK (kind ~ '^[A-Z][A-Z0-9_]{1,19}$');

CREATE TABLE IF NOT EXISTS crm_schema.contract_step_completions (
    contract_id UUID NOT NULL REFERENCES crm_schema.contracts (id) ON DELETE CASCADE,
    -- Mã bước trong cấu hình; tên chụp lại để vẫn đọc được khi cấu hình đổi hoặc bỏ bước.
    step_id     VARCHAR(40) NOT NULL,
    step_name   VARCHAR(120) NOT NULL,
    note        VARCHAR(2000),
    done_by     UUID NOT NULL,
    done_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (contract_id, step_id)
);

ALTER TABLE crm_schema.contracts ADD COLUMN IF NOT EXISTS signer_name VARCHAR(200);
ALTER TABLE crm_schema.contracts ADD COLUMN IF NOT EXISTS signer_title VARCHAR(200);
ALTER TABLE crm_schema.contracts ADD COLUMN IF NOT EXISTS signer_authorization VARCHAR(500);
