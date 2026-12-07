-- Mặc định điền sẵn ở form SỬA phiếu thu/chi sinh từ quy trình: lý do và tài khoản/quỹ theo từng tenant.
-- JSONB { expenseReasonId, incomeReasonId, expenseAccountId, incomeAccountId } tham chiếu id danh mục của chính tenant.
-- NULL = chưa cấu hình, hành vi như cũ (không điền). Chỉ đọc/ghi ở cài đặt; không ghi vào phiếu. Bản app cũ bỏ qua cột mới.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE finance_schema.settings
    ADD COLUMN IF NOT EXISTS procedure_voucher_defaults JSONB;
