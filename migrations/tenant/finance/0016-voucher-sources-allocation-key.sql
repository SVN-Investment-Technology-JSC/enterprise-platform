-- Hồ sơ nhiều dự án (PHA 1): một hồ sơ quy trình có thể sinh nhiều phiếu, mỗi dòng phân bổ (dự án) một phiếu.
--
-- 1. `allocation_key`: khoá dòng phân bổ của hồ sơ ('' với phiếu một-hồ-sơ-một-phiếu và nguồn ngoài Quy trình). Mọi dòng
--    cũ nhận '' nhờ DEFAULT, không cần chép dữ liệu.
-- 2. Unique mới (tenant_id, instance_id, allocation_key): một dòng phân bổ = một phiếu. Bản app cũ chỉ ghi '' nên vẫn được
--    chặn trùng đúng như ràng buộc cũ.
-- 3. CHƯA gỡ ràng buộc cũ UNIQUE (tenant_id, instance_id) ở đây: gỡ là nới lỏng, tách riêng thành pha 2
--    (0017-voucher-sources-drop-instance-unique.sql), chỉ đăng ký và áp sau khi code mới đã deploy hết. Trong lúc ràng buộc cũ
--    còn, Tài chính báo Quy trình chưa hỗ trợ tách phiếu (capabilities) nên không mẫu nào công bố được công tắc này.
-- Chỉ thêm cột và index; bản app cũ không đọc cột mới nên chạy bình thường.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE finance_schema.voucher_sources ADD COLUMN IF NOT EXISTS allocation_key VARCHAR(100) NOT NULL DEFAULT '';

CREATE UNIQUE INDEX IF NOT EXISTS uq_finance_voucher_sources_instance_allocation
    ON finance_schema.voucher_sources (tenant_id, instance_id, allocation_key)
    WHERE instance_id IS NOT NULL;
