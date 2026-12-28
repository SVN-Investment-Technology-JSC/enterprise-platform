-- 0083: ERP Connect — link mời cá nhân và link vào lại mặc định KHÔNG hết hạn (khỏi phải gửi lại link cho khách), kèm cài đặt
-- "Hạn link mời" theo công ty. Số 0083 vì 0081 và 0082 đã có nhánh khác giữ chỗ.
-- * `settings.invite_link_hours`: số giờ của link cấp từ nay (Mời khách, Gửi lại link, Cấp lại link vào); 0 = không hết hạn (mặc định).
--   API/giao diện gọi là `inviteExpiryHours` (null = không hết hạn ↔ 0 ở cột), chỉ cho chọn 48 / 168 / 720; cột chặn 0–8760 (1 năm).
-- * Mở lại lời mời cá nhân ĐANG CHỜ (kể cả đã quá hạn) bằng hạn "không hết hạn" (now() + 100 năm, như QR công ty), CHỈ khi đủ cả:
--   lời mời của doanh nghiệp (kind = 'tenant'), không phải link chung (shared = false), gắn với một tài khoản khách (account_id),
--   chưa thu hồi (revoked_at IS NULL), chưa dùng lần nào (used_count = 0, first_session_id IS NULL, không có dòng invitation_redemptions),
--   tài khoản khách còn hoạt động (status = 'active'), và:
--     - link mời thường (max_uses IS NULL): khách CHƯA vào (customer_accounts.joined_at IS NULL);
--     - link vào lại (max_uses = 1): chưa dùng (vẫn chỉ dùng MỘT lần).
--   Không đụng: lời mời đã dùng / khách đã vào, lời mời đã thu hồi, link vào lại đã dùng, link chung / QR công ty, link nhóm, lời mời
--   không gắn tài khoản. Mỗi khách chỉ có tối đa một lời mời chưa thu hồi (cấp link mới là thu hồi link cũ) nên không mở lại link cũ đã bị thay.
-- Chạy lại nhiều lần vẫn an toàn: cột thêm bằng IF NOT EXISTS, ràng buộc kiểm tra trước khi thêm, và chỉ đổi lời mời còn hạn dưới 50 năm.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

ALTER TABLE connect_schema.settings
  ADD COLUMN IF NOT EXISTS invite_link_hours integer NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'settings_invite_link_hours_check' AND conrelid = 'connect_schema.settings'::regclass
  ) THEN
    ALTER TABLE connect_schema.settings
      ADD CONSTRAINT settings_invite_link_hours_check CHECK (invite_link_hours >= 0 AND invite_link_hours <= 8760);
  END IF;
END $$;

COMMENT ON COLUMN connect_schema.settings.invite_link_hours IS
  'Hạn link mời cá nhân / link vào lại (giờ) cấp từ nay; 0 = không hết hạn (mặc định).';

UPDATE connect_schema.customer_invitations i
   SET expires_at = now() + interval '100 years'
  FROM connect_schema.customer_accounts a
 WHERE a.id = i.account_id
   AND i.kind = 'tenant'
   AND i.shared = false
   AND i.account_id IS NOT NULL
   AND i.revoked_at IS NULL
   AND i.used_count = 0
   AND i.first_session_id IS NULL
   AND NOT EXISTS (SELECT 1 FROM connect_schema.invitation_redemptions r WHERE r.invitation_id = i.id)
   AND a.status = 'active'
   AND ((i.max_uses IS NULL AND a.joined_at IS NULL) OR i.max_uses = 1)
   AND i.expires_at < now() + interval '50 years';
