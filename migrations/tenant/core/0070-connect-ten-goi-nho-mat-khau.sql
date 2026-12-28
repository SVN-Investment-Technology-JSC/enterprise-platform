-- 0070: SVN Connect ngang bằng chat nội bộ (đợt 23/12).
-- * `conversation_prefs.alias`: tên gợi nhớ RIÊNG của người xem cho hội thoại 1-1 (nhân viên đặt cho khách, khách đặt cho hội thoại); chỉ người đặt thấy.
-- * `customer_sessions.source`: phiên sinh ra từ đâu ('guest' | 'link' | 'reentry' | 'pairing' | 'otp' | 'identity' | 'account'). Phiên vào bằng link/link vào lại
--   do doanh nghiệp cấp trong 30 phút đầu là "phiên doanh nghiệp mới" (luật đặt lại mật khẩu tài khoản chung, xem 0072 và platform 0036); phiên cũ để NULL.
-- Mật khẩu KHÔNG còn ở DB doanh nghiệp: tài khoản khách dùng chung nằm ở DB nền tảng (platform 0036, `connect_identities`). Bản nháp sáng 23/12 có bảng
-- `customer_credentials` ở đây; bản nháp đó chưa áp vào DB nào nên đã bỏ khỏi file.
-- Chỉ thêm cột có thể rỗng; chạy lại nhiều lần vẫn an toàn; api cũ không đọc các cột mới. Chạy TRƯỚC khi đưa api mới lên
-- (api mới chưa thấy cột `alias` thì đặt tên gợi nhớ trả 503, chưa thấy cột `source` thì không ghi nguồn phiên).
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE connect_schema.conversation_prefs ADD COLUMN IF NOT EXISTS alias varchar(60);
COMMENT ON COLUMN connect_schema.conversation_prefs.alias IS 'Tên gợi nhớ riêng của người xem cho hội thoại 1-1; null = không đặt';

ALTER TABLE connect_schema.customer_sessions ADD COLUMN IF NOT EXISTS source varchar(16);
COMMENT ON COLUMN connect_schema.customer_sessions.source IS 'Lối vào tạo phiên (guest/link/reentry/pairing/otp/identity/account); null = phiên trước 0070';
