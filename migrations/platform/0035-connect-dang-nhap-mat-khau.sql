-- 0035: SVN Connect: mã CHUYỂN ĐĂNG NHẬP một lần cho tài khoản khách dùng chung (đăng nhập bằng số điện thoại + mật khẩu ở trang đăng nhập ERP).
-- * account_login_handoffs: trang đăng nhập ERP (khác tên miền cổng khách) không đặt được cookie của cổng khách, nên máy chủ cấp một mã DÙNG MỘT LẦN (~60 giây)
--   gắn với TÀI KHOẢN (connect_identities, DB nền tảng); cổng khách đổi mã lấy phiên tài khoản (đặt cookie trên tên miền của cổng). Chỉ lưu sha256 của mã;
--   mã đánh dấu đã dùng nguyên tử.
-- Bản nháp sáng 23/12 của file này có `customer_login_index` (mật khẩu theo từng doanh nghiệp) và mã chuyển theo doanh nghiệp; bản nháp đó chưa áp vào DB nào nên
-- đã thay bằng nội dung này (mật khẩu nằm ở tài khoản chung, xem 0036).
-- Chỉ thêm bảng mới; chạy lại nhiều lần vẫn an toàn; api cũ không đọc bảng này. Chạy TRƯỚC khi đưa api mới lên.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS connect_platform_schema.account_login_handoffs (
  code_hash char(64) PRIMARY KEY,
  identity_id uuid NOT NULL REFERENCES connect_platform_schema.connect_identities(id) ON DELETE CASCADE,
  platform varchar(16) NOT NULL DEFAULT 'web',
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS account_login_handoffs_expires_idx ON connect_platform_schema.account_login_handoffs(expires_at);
COMMENT ON TABLE connect_platform_schema.account_login_handoffs IS 'Mã chuyển đăng nhập một lần (sha256) từ trang đăng nhập ERP sang cổng khách; sống ~60 giây';
