-- 0070: SVN Connect ngang bằng chat nội bộ (đợt 23/12) và đăng nhập của KHÁCH bằng số điện thoại + mật khẩu.
-- * `conversation_prefs.alias`: tên gợi nhớ RIÊNG của người xem cho hội thoại 1-1 (nhân viên đặt cho khách, khách đặt cho hội thoại); chỉ người đặt thấy.
-- * `customer_sessions.source`: phiên sinh ra từ đâu ('guest' | 'link' | 'reentry' | 'pairing' | 'otp' | 'identity' | 'password'). Phiên vào bằng link/QR/ghép máy/OTP
--   trong 30 phút đầu được đặt lại mật khẩu không cần mật khẩu cũ (cách lấy lại khi quên: nhân viên "Cấp lại link vào"); phiên cũ để NULL (không tính là mới).
-- * `customer_credentials`: mật khẩu là của TỪNG tài khoản khách trong doanh nghiệp này (không phải danh tính dùng chung nền tảng), nên nhân viên doanh nghiệp
--   chỉ đặt lại được mật khẩu ở chính doanh nghiệp mình. `login_phone` (E.164) duy nhất trong doanh nghiệp; `password_hash` là scrypt như mật khẩu nhân viên;
--   `failed_count`/`locked_until`: khoá 15 phút sau 10 lần sai. Chỉ mục tra số → doanh nghiệp nằm ở DB nền tảng (migration platform 0035, chỉ lưu băm số).
-- Chỉ thêm cột có thể rỗng và bảng mới; chạy lại nhiều lần vẫn an toàn; api cũ không đọc các cột/bảng mới. Chạy TRƯỚC khi đưa api mới lên
-- (api mới chưa thấy cột `alias` thì đặt tên gợi nhớ trả 503, chưa thấy bảng mật khẩu thì coi như chưa có mật khẩu).
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE connect_schema.conversation_prefs ADD COLUMN IF NOT EXISTS alias varchar(60);
COMMENT ON COLUMN connect_schema.conversation_prefs.alias IS 'Tên gợi nhớ riêng của người xem cho hội thoại 1-1; null = không đặt';

ALTER TABLE connect_schema.customer_sessions ADD COLUMN IF NOT EXISTS source varchar(16);
COMMENT ON COLUMN connect_schema.customer_sessions.source IS 'Lối vào tạo phiên (guest/link/reentry/pairing/otp/identity/password); null = phiên trước 0070';

CREATE TABLE IF NOT EXISTS connect_schema.customer_credentials (
  account_id uuid PRIMARY KEY REFERENCES connect_schema.customer_accounts(id) ON DELETE CASCADE,
  login_phone varchar(20) NOT NULL,
  password_hash text NOT NULL,
  password_set_at timestamptz NOT NULL DEFAULT now(),
  failed_count integer NOT NULL DEFAULT 0,
  locked_until timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS customer_credentials_login_phone_idx ON connect_schema.customer_credentials(login_phone);
