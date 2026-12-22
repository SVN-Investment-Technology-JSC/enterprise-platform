-- 0068: SVN Connect lưu IP GỐC của khách trong DB của doanh nghiệp (yêu cầu pháp lý: lưu thông tin truy cập kèm địa chỉ IP; biết khách vào qua lời mời/QR nào, từ đâu).
-- * Phiên khách: `ip` = IP lúc tạo phiên (vào bằng QR/link, đăng nhập, ghép thiết bị), `last_ip` = IP lần làm mới phiên gần nhất.
-- * Lượt dùng lời mời (`invitation_redemptions`): IP của người dùng lời mời/QR (gắn với người giới thiệu qua lời mời).
-- * Nhật ký Connect (`audit_logs`): IP của các thao tác của khách (vào, tham gia, nâng cấp, phiên mới...).
-- Chỉ thêm cột có thể rỗng; chạy lại nhiều lần vẫn an toàn; api cũ không ghi các cột mới (để NULL). Chạy TRƯỚC khi đưa api mới lên.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE connect_schema.customer_sessions ADD COLUMN IF NOT EXISTS ip varchar(64);
ALTER TABLE connect_schema.customer_sessions ADD COLUMN IF NOT EXISTS last_ip varchar(64);
ALTER TABLE connect_schema.invitation_redemptions ADD COLUMN IF NOT EXISTS ip varchar(64);
ALTER TABLE connect_schema.audit_logs ADD COLUMN IF NOT EXISTS ip varchar(64);
