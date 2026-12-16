-- Hồ sơ nhiều dự án (PHA 2): gỡ ràng buộc cũ "một hồ sơ = một phiếu" UNIQUE (tenant_id, instance_id).
--
-- CHỈ ĐĂNG KÝ VÀ ÁP SAU KHI code mới (Tài chính + Quy trình, nhánh feat/thanh-toan-nhieu-du-an) ĐÃ DEPLOY HẾT và chạy ổn định
-- (xem docs/thanh-toan-nhieu-du-an.md, mục "Thứ tự deploy"). Lý do: đây là thay đổi NỚI LỎNG; sau khi áp, hồ sơ nhiều dự án sinh
-- nhiều dòng nguồn cho cùng một hồ sơ, và nếu lúc đó phải lùi image về bản cũ thì bản cũ chỉ đọc được một dòng. Pha 1
-- (0016) đã có unique (tenant_id, instance_id, allocation_key) thay thế, nên bản cũ (luôn ghi allocation_key = '') vẫn được
-- chặn trùng như trước.
-- Sau khi áp, Tài chính báo `splitByProject` trong capabilities và Quy trình mới cho công bố mẫu bật "Tách phiếu theo dự án".
-- Idempotent: gỡ khi còn, không có thì thôi.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE finance_schema.voucher_sources DROP CONSTRAINT IF EXISTS uq_finance_voucher_sources_instance;
