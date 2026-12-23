-- 0035: SVN Connect: KHÁCH đăng nhập bằng số điện thoại + mật khẩu (mật khẩu nằm ở DB của từng doanh nghiệp, bảng connect_schema.customer_credentials, migration tenant 0070).
-- * customer_login_index: chỉ mục định tuyến "số (đã băm HMAC, như phone_hash của danh tính) này có mật khẩu đăng nhập ở tài khoản khách nào của doanh nghiệp nào".
--   KHÔNG lưu số điện thoại rõ, không lưu mật khẩu; một số có thể có mật khẩu ở nhiều doanh nghiệp (mỗi nơi một mật khẩu riêng). Dòng cũ (đổi số, khách bị xoá/rời) bị bỏ
--   qua khi đăng nhập và được dọn dần; đối chiếu thật luôn ở DB doanh nghiệp.
-- * customer_login_handoffs: mã DÙNG MỘT LẦN (~60 giây) để trang đăng nhập ERP (khác tên miền cổng khách) chuyển khách sang cổng khách: chỉ lưu sha256 của mã;
--   cổng khách đổi mã lấy phiên (đặt cookie trên tên miền của cổng), mã đánh dấu đã dùng nguyên tử.
-- Chỉ thêm bảng mới; chạy lại nhiều lần vẫn an toàn; api cũ không đọc các bảng này. Chạy TRƯỚC khi đưa api mới lên.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS connect_platform_schema.customer_login_index (
  phone_hash text NOT NULL,
  tenant_id uuid NOT NULL,
  account_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (phone_hash, tenant_id, account_id)
);
CREATE INDEX IF NOT EXISTS customer_login_index_account_idx ON connect_platform_schema.customer_login_index(tenant_id, account_id);

CREATE TABLE IF NOT EXISTS connect_platform_schema.customer_login_handoffs (
  code_hash char(64) PRIMARY KEY,
  tenant_id uuid NOT NULL,
  account_id uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS customer_login_handoffs_expires_idx ON connect_platform_schema.customer_login_handoffs(expires_at);
