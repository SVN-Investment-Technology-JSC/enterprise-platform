-- 0034: SVN Connect lưu IP GỐC của khách (yêu cầu pháp lý: lưu thông tin truy cập kèm địa chỉ IP), bên cạnh `ip_hash` cũ (vẫn dùng cho giới hạn tần suất).
-- * Phiên danh tính: `ip` = IP lúc đăng nhập, `last_ip` = IP lần làm mới phiên gần nhất.
-- * Nhật ký OTP, yêu cầu OTP, nhật ký danh tính (đăng ký/đăng nhập/tham gia/đổi số/xoá) và ghép thiết bị: `ip` tại thời điểm thao tác.
-- IP lấy từ `request.ip` của api (Express `trust proxy` chỉ tin chặng proxy nội bộ nên là IP thật của client); IPv4 dạng `::ffff:a.b.c.d` lưu thành `a.b.c.d`.
-- Chỉ thêm cột có thể rỗng; chạy lại nhiều lần vẫn an toàn; api cũ không ghi các cột mới (để NULL). Chạy TRƯỚC khi đưa api mới lên.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE connect_platform_schema.connect_identity_sessions ADD COLUMN IF NOT EXISTS ip varchar(64);
ALTER TABLE connect_platform_schema.connect_identity_sessions ADD COLUMN IF NOT EXISTS last_ip varchar(64);
ALTER TABLE connect_platform_schema.otp_log ADD COLUMN IF NOT EXISTS ip varchar(64);
ALTER TABLE connect_platform_schema.connect_otp_requests ADD COLUMN IF NOT EXISTS ip varchar(64);
ALTER TABLE connect_platform_schema.identity_audit ADD COLUMN IF NOT EXISTS ip varchar(64);
ALTER TABLE connect_platform_schema.device_pairings ADD COLUMN IF NOT EXISTS ip varchar(64);
