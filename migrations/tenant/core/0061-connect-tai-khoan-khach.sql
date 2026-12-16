-- SVN Connect (kênh chat với khách hàng, đối tác): tài khoản khách, định danh, lời mời, phiên, thiết bị, yêu cầu OTP.
-- * Khách KHÔNG nằm trong core_schema.users và không liên kết crm_schema: họ là danh bạ riêng của kênh này, nằm trong DB của đúng một tenant
--   (cột tenant_id giữ để phòng thủ nhiều lớp và để audit; ranh giới thật là DB tenant). Không có bảng nào ở đây tham chiếu bảng của core hay chat nội bộ.
-- * customer_accounts.identity_id: danh tính khách dùng chung ở DB nền tảng (connect_platform_schema.connect_identities); KHÔNG có khoá ngoại (khác DB). Tài khoản
--   của tenant là RIÊNG: tên hiển thị, trạng thái (chặn/rời) chỉ có hiệu lực ở tenant này; tenant không biết khách có tài khoản ở tenant khác.
-- * customer_identities: số điện thoại (E.164) của khách trong tenant (nhân viên tenant thấy để liên hệ), duy nhất trong tenant; khách vãng lai không có số (hoặc số do lời mời cá nhân ghi sẵn, chưa xác minh). Sao chép từ danh tính khi
--   khách tham gia và cập nhật khi khách đổi số.
-- * customer_invitations: mã mời lưu BĂM (không lưu mã gốc), có hạn, số lần dùng, thu hồi; kind 'group' dẫn thẳng vào một nhóm.
-- * customer_sessions: refresh token lưu BĂM; customer_devices: đăng ký nhận đẩy (web push / FCM) riêng cho khách.
-- * otp_ledger: sổ đếm mã OTP đã gửi tính cho tenant (hạn mức theo ngày/tháng ở Super admin). Mã OTP và việc đối chiếu nằm ở DB nền tảng, không ở đây.
-- Chỉ thêm bảng mới, chạy lại nhiều lần vẫn an toàn; không gán quyền cho ai (quyền connect.* cấu hình ở web).
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE SCHEMA IF NOT EXISTS connect_schema;

CREATE TABLE IF NOT EXISTS connect_schema.customer_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  display_name varchar(80) NOT NULL,
  identity_id uuid,
  -- 'guest' = khách vãng lai (vào bằng link, chưa xác minh số điện thoại, không có danh tính nền tảng); 'verified' = đã xác minh số.
  verification varchar(10) NOT NULL DEFAULT 'verified' CHECK (verification IN ('guest', 'verified')),
  status varchar(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'blocked', 'deleted', 'left')),
  created_via_invitation_id uuid,
  -- Khách do NHÂN VIÊN tạo trước ("chờ tham gia"): joined_at NULL cho tới khi khách mở link cá nhân lần đầu. Tài khoản chờ chưa có phiên nên không đọc được gì.
  joined_at timestamptz DEFAULT now(),
  created_by_user_id uuid,
  -- Tuỳ chọn nhận thông báo của khách: {"browser": bool, "app": bool, "zalo": bool}; thiếu khoá = bật.
  notify_prefs jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- Mức chia sẻ NỘI BỘ của khách (chỉ nhân viên thấy; không bao giờ có trong DTO của khách): private = người phụ trách + người được giao đích danh; unit = cả nhánh đơn vị của người phụ trách; company = mọi nhân viên có quyền xem hộp thư khách.
  share_level varchar(16) NOT NULL DEFAULT 'private' CHECK (share_level IN ('private', 'unit', 'company')),
  last_seen_at timestamptz,
  -- Lần gần nhất báo "có tin nhắn mới" qua Zalo (giới hạn tần suất) và gửi lời mời qua Zalo.
  -- Khách đang MỞ một hội thoại (tín hiệu nhịp từ cổng/ứng dụng, vài chục giây): không đẩy thông báo cho hội thoại đang xem.
  viewing_conversation_id uuid,
  viewing_at timestamptz,
  zalo_notified_at timestamptz,
  zalo_invited_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS customer_accounts_identity_idx ON connect_schema.customer_accounts(identity_id) WHERE identity_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS connect_schema.customer_identities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES connect_schema.customer_accounts(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL,
  provider varchar(16) NOT NULL CHECK (provider IN ('phone')),
  subject varchar(254) NOT NULL,
  verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, subject)
);
CREATE INDEX IF NOT EXISTS customer_identities_account_idx ON connect_schema.customer_identities(account_id);

CREATE TABLE IF NOT EXISTS connect_schema.customer_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  kind varchar(16) NOT NULL DEFAULT 'tenant' CHECK (kind IN ('tenant', 'group')),
  code_hash char(64) NOT NULL UNIQUE,
  code_hint varchar(8) NOT NULL DEFAULT '',
  label varchar(120) NOT NULL DEFAULT '',
  -- Lời mời CÁ NHÂN (tên/số khách biết trước, dùng một lần) hoặc lời mời CHUNG của doanh nghiệp (shared: ai quét cũng tạo hội thoại MỚI vào hộp thư chung).
  -- Lời mời gắn sẵn với một tài khoản khách đã tạo trước (nhân viên tạo khách, hoặc cấp lại link cho khách đã có): mở link là vào đúng tài khoản đó.
  account_id uuid,
  -- Link cá nhân gắn tài khoản chỉ dùng được trên thiết bị ĐẦU TIÊN (phiên đầu): thiết bị khác phải ghép bằng QR hoặc nhân viên gửi lại link (thu hồi link cũ).
  first_session_id uuid,
  invitee_name varchar(80),
  invitee_phone varchar(20),
  shared boolean NOT NULL DEFAULT false,
  assigned_user_id uuid,
  group_conversation_id uuid,
  expires_at timestamptz NOT NULL,
  max_uses integer CHECK (max_uses IS NULL OR max_uses > 0),
  used_count integer NOT NULL DEFAULT 0,
  revoked_at timestamptz,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS customer_invitations_created_idx ON connect_schema.customer_invitations(created_at DESC);

CREATE TABLE IF NOT EXISTS connect_schema.invitation_redemptions (
  invitation_id uuid NOT NULL REFERENCES connect_schema.customer_invitations(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES connect_schema.customer_accounts(id) ON DELETE CASCADE,
  redeemed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (invitation_id, account_id)
);

CREATE TABLE IF NOT EXISTS connect_schema.customer_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES connect_schema.customer_accounts(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL,
  identity_session_id uuid,
  refresh_hash char(64) NOT NULL UNIQUE,
  previous_refresh_hash char(64),
  user_agent varchar(300) NOT NULL DEFAULT '',
  ip_hash char(64),
  platform varchar(16) NOT NULL DEFAULT 'web',
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);
CREATE INDEX IF NOT EXISTS customer_sessions_account_idx ON connect_schema.customer_sessions(account_id) WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS connect_schema.customer_devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES connect_schema.customer_accounts(id) ON DELETE CASCADE,
  session_id uuid REFERENCES connect_schema.customer_sessions(id) ON DELETE SET NULL,
  kind varchar(16) NOT NULL CHECK (kind IN ('webpush', 'fcm')),
  platform varchar(16) NOT NULL DEFAULT 'web',
  token text NOT NULL,
  keys jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  disabled_at timestamptz,
  UNIQUE (kind, token)
);
CREATE INDEX IF NOT EXISTS customer_devices_account_idx ON connect_schema.customer_devices(account_id) WHERE disabled_at IS NULL;

CREATE TABLE IF NOT EXISTS connect_schema.otp_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel varchar(16) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS otp_ledger_created_idx ON connect_schema.otp_ledger(created_at DESC);
CREATE INDEX IF NOT EXISTS customer_sessions_identity_idx ON connect_schema.customer_sessions(identity_session_id) WHERE identity_session_id IS NOT NULL;

-- Giao trao đổi: cấp quyền truy cập đích danh (một nhân viên hoặc cả một đơn vị) vào khách và hội thoại riêng của khách; có hạn tuỳ chọn, thu hồi được. Chỉ nhân viên thấy.
CREATE TABLE IF NOT EXISTS connect_schema.customer_shares (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES connect_schema.customer_accounts(id) ON DELETE CASCADE,
  grantee_type varchar(8) NOT NULL CHECK (grantee_type IN ('user', 'unit')),
  grantee_id uuid NOT NULL,
  note text,
  expires_at timestamptz,
  revoked_at timestamptz,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS customer_shares_customer_idx ON connect_schema.customer_shares(customer_id) WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS customer_shares_grantee_idx ON connect_schema.customer_shares(grantee_type, grantee_id) WHERE revoked_at IS NULL;

-- Nhật ký gửi thông báo đẩy/Zalo cho KHÁCH: mỗi (sự kiện, khách, kênh) tối đa một lần, để worker thử lại không gửi trùng và để tính hạn mức Zalo theo ngày. Không chứa nội dung, số điện thoại hay token.
CREATE TABLE IF NOT EXISTS connect_schema.push_deliveries (
  event_id uuid NOT NULL,
  account_id uuid NOT NULL REFERENCES connect_schema.customer_accounts(id) ON DELETE CASCADE,
  channel varchar(8) NOT NULL CHECK (channel IN ('fcm', 'webpush', 'zalo')),
  sent_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (event_id, account_id, channel)
);
CREATE INDEX IF NOT EXISTS push_deliveries_sent_idx ON connect_schema.push_deliveries(channel, sent_at DESC);

-- Cấu hình Connect của CÔNG TY (một dòng): mức chia sẻ mặc định của khách mới, nhân viên phụ trách có tự đổi mức chia sẻ không, nhắn riêng với khách từ nhóm chung.
CREATE TABLE IF NOT EXISTS connect_schema.settings (
  id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  default_share_level varchar(16) NOT NULL DEFAULT 'private' CHECK (default_share_level IN ('private', 'unit', 'company')),
  owners_may_change_share boolean NOT NULL DEFAULT true,
  allow_group_dm boolean NOT NULL DEFAULT true,
  notify_owner_on_dm boolean NOT NULL DEFAULT true,
  -- Thông báo đẩy cho khách có kèm đoạn xem trước nội dung tin không (khách tự tắt được riêng); số tin Zalo tối đa mỗi ngày của công ty.
  customer_push_preview boolean NOT NULL DEFAULT true,
  zalo_notice_daily_max integer NOT NULL DEFAULT 200 CHECK (zalo_notice_daily_max >= 0),
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO connect_schema.settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
CREATE INDEX IF NOT EXISTS customer_sessions_prev_idx ON connect_schema.customer_sessions(previous_refresh_hash) WHERE previous_refresh_hash IS NOT NULL;
