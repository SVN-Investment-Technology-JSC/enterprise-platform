-- 0079: SVN Connect theo mẫu — phần W7: VÙNG "CÁ NHÂN" (bạn bè, chat 1-1 giữa bạn bè, nhóm cá nhân, nhật ký "Riêng tư / Cộng đồng", tệp "chỉ lưu điện thoại").
-- Các bảng này CHỈ CÓ DỮ LIỆU trong DB của tenant hệ thống "vùng cá nhân" (mã `ca-nhan`, không có người dùng ERP); ở DB của doanh nghiệp chúng luôn rỗng (migration
-- core chạy cho mọi tenant nên tạo ở mọi nơi; không api nào của doanh nghiệp đọc/ghi chúng). Nhóm cá nhân và chat 1-1 giữa bạn bè dùng LẠI bảng hội thoại/tin/tệp
-- có sẵn của connect_schema (nhóm `kind = 'group'`; chat bạn bè là nhóm 2 người có `group_settings.personalDirect = true`).
-- * personal_friend_requests / personal_friends / personal_blocks: lời mời kết bạn (qua số điện thoại, QR/link, mã), bạn bè (hai dòng đối xứng), chặn.
-- * personal_direct_chats: cặp bạn bè → chat 1-1 (giữ lại khi huỷ kết bạn để kết bạn lại dùng tiếp lịch sử).
-- * personal_posts (+ ảnh, thích, bình luận): nhật ký cá nhân; `visibility` private = chỉ mình, community = bạn bè.
-- * attachment_relays / attachment_downloads: tệp trong chat cá nhân chỉ GIỮ TẠM trên máy chủ: xoá khỏi kho khi mọi người nhận đã tải hoặc quá hạn (Super admin).
-- Chỉ thêm bảng mới; chạy lại nhiều lần vẫn an toàn; api cũ không đọc bảng mới. Không gán quyền cho ai.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS connect_schema.personal_friend_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  from_id uuid NOT NULL REFERENCES connect_schema.customer_accounts(id) ON DELETE CASCADE,
  to_id uuid NOT NULL REFERENCES connect_schema.customer_accounts(id) ON DELETE CASCADE,
  via varchar(8) NOT NULL DEFAULT 'phone' CHECK (via IN ('phone', 'link', 'qr', 'code')),
  invitation_id uuid,
  message varchar(200),
  status varchar(10) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'declined', 'cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz,
  CHECK (from_id <> to_id)
);
COMMENT ON TABLE connect_schema.personal_friend_requests IS 'Vùng Cá nhân: lời mời kết bạn (chỉ có dữ liệu ở DB vùng cá nhân)';
CREATE UNIQUE INDEX IF NOT EXISTS personal_friend_requests_pending_idx ON connect_schema.personal_friend_requests(from_id, to_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS personal_friend_requests_to_idx ON connect_schema.personal_friend_requests(to_id) WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS connect_schema.personal_friends (
  account_id uuid NOT NULL REFERENCES connect_schema.customer_accounts(id) ON DELETE CASCADE,
  friend_id uuid NOT NULL REFERENCES connect_schema.customer_accounts(id) ON DELETE CASCADE,
  since timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, friend_id),
  CHECK (account_id <> friend_id)
);
COMMENT ON TABLE connect_schema.personal_friends IS 'Vùng Cá nhân: bạn bè (mỗi tình bạn hai dòng đối xứng)';
CREATE INDEX IF NOT EXISTS personal_friends_friend_idx ON connect_schema.personal_friends(friend_id);

CREATE TABLE IF NOT EXISTS connect_schema.personal_blocks (
  account_id uuid NOT NULL REFERENCES connect_schema.customer_accounts(id) ON DELETE CASCADE,
  blocked_id uuid NOT NULL REFERENCES connect_schema.customer_accounts(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, blocked_id),
  CHECK (account_id <> blocked_id)
);
COMMENT ON TABLE connect_schema.personal_blocks IS 'Vùng Cá nhân: người mình đã chặn (không kết bạn, không nhắn 1-1, không thấy nhật ký của nhau)';
CREATE INDEX IF NOT EXISTS personal_blocks_blocked_idx ON connect_schema.personal_blocks(blocked_id);

CREATE TABLE IF NOT EXISTS connect_schema.personal_direct_chats (
  low_id uuid NOT NULL REFERENCES connect_schema.customer_accounts(id) ON DELETE CASCADE,
  high_id uuid NOT NULL REFERENCES connect_schema.customer_accounts(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL UNIQUE REFERENCES connect_schema.conversations(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (low_id, high_id),
  CHECK (low_id < high_id)
);
COMMENT ON TABLE connect_schema.personal_direct_chats IS 'Vùng Cá nhân: chat 1-1 của một cặp bạn bè (nhóm 2 người, group_settings.personalDirect)';

CREATE TABLE IF NOT EXISTS connect_schema.personal_posts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  author_id uuid NOT NULL REFERENCES connect_schema.customer_accounts(id) ON DELETE CASCADE,
  body text NOT NULL DEFAULT '' CHECK (char_length(body) <= 5000),
  visibility varchar(10) NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'community')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz,
  deleted_at timestamptz
);
COMMENT ON TABLE connect_schema.personal_posts IS 'Vùng Cá nhân: nhật ký (private = chỉ mình; community = bạn bè thấy)';
CREATE INDEX IF NOT EXISTS personal_posts_author_idx ON connect_schema.personal_posts(author_id, created_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS personal_posts_community_idx ON connect_schema.personal_posts(created_at DESC) WHERE deleted_at IS NULL AND visibility = 'community';

CREATE TABLE IF NOT EXISTS connect_schema.personal_post_media (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES connect_schema.customer_accounts(id) ON DELETE CASCADE,
  post_id uuid REFERENCES connect_schema.personal_posts(id) ON DELETE CASCADE,
  position smallint NOT NULL DEFAULT 0,
  storage_key text NOT NULL,
  content_type varchar(60) NOT NULL,
  size_bytes bigint NOT NULL CHECK (size_bytes > 0),
  completed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE connect_schema.personal_post_media IS 'Vùng Cá nhân: ảnh của bài nhật ký (chưa gắn bài thì bị dọn sau 24 giờ)';
CREATE INDEX IF NOT EXISTS personal_post_media_post_idx ON connect_schema.personal_post_media(post_id, position);
CREATE INDEX IF NOT EXISTS personal_post_media_orphan_idx ON connect_schema.personal_post_media(created_at) WHERE post_id IS NULL;

CREATE TABLE IF NOT EXISTS connect_schema.personal_post_likes (
  post_id uuid NOT NULL REFERENCES connect_schema.personal_posts(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES connect_schema.customer_accounts(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (post_id, account_id)
);

CREATE TABLE IF NOT EXISTS connect_schema.personal_post_comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id uuid NOT NULL REFERENCES connect_schema.personal_posts(id) ON DELETE CASCADE,
  author_id uuid NOT NULL REFERENCES connect_schema.customer_accounts(id) ON DELETE CASCADE,
  body varchar(1000) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE INDEX IF NOT EXISTS personal_post_comments_post_idx ON connect_schema.personal_post_comments(post_id, created_at) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS connect_schema.attachment_relays (
  attachment_id uuid PRIMARY KEY REFERENCES connect_schema.attachments(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES connect_schema.conversations(id) ON DELETE CASCADE,
  uploaded_by uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  purged_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE connect_schema.attachment_relays IS 'Vùng Cá nhân: tệp chỉ giữ tạm (chuyển tiếp) — xoá object khi mọi người nhận đã tải hoặc quá expires_at';
CREATE INDEX IF NOT EXISTS attachment_relays_live_idx ON connect_schema.attachment_relays(expires_at) WHERE purged_at IS NULL;

CREATE TABLE IF NOT EXISTS connect_schema.attachment_downloads (
  attachment_id uuid NOT NULL REFERENCES connect_schema.attachments(id) ON DELETE CASCADE,
  account_id uuid NOT NULL,
  downloaded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (attachment_id, account_id)
);
COMMENT ON TABLE connect_schema.attachment_downloads IS 'Vùng Cá nhân: ai đã tải tệp chuyển tạm (đủ người nhận thì xoá tệp khỏi kho)';
