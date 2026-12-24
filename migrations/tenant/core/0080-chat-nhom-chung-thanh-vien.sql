-- 0080: chat nội bộ — cuộc trò chuyện chung toàn công ty ('company', tự gồm mọi người dùng, không có danh sách thành viên) thành
-- NHÓM THƯỜNG có quản lý thành viên, đánh dấu bằng cột mới `company_wide`:
-- * Thành viên = mọi người dùng đang hoạt động lúc chạy (`status = 'active' AND is_active`); dòng thành viên đã có (mốc đọc, tắt
--   thông báo, ghim, xoá lịch sử) giữ nguyên, người đã nghỉ được đánh dấu rời nhóm. Lịch sử tin không lọc theo lúc vào nhóm nên không ai
--   mất tin. `joined_at` = lúc tài khoản được tạo (không sớm hơn lúc tạo cuộc): mốc "chưa đọc" khi chưa từng đọc vẫn như cuộc chung cũ.
-- * Trưởng nhóm = người có quyền quản lý cuộc chung lúc chạy: vai trò 'tenant-admin', hoặc vai trò/quyền gán trực tiếp có
--   'core.chat.company.manage' hay 'tenant.manage'. Không ai có thì người vào sớm nhất làm trưởng nhóm.
-- * Bật "duyệt thành viên mới" (`group_settings.joinApproval = true`); tên trống thì đặt 'Tất cả nội bộ' (nhóm bắt buộc có tên).
-- Nhân viên mới từ nay KHÔNG tự vào; máy chủ không còn tự tạo cuộc 'company'. Chạy lại nhiều lần vẫn an toàn: chỉ đổi dòng còn
-- kind = 'company' (sau lần đầu không còn dòng nào).
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE chat_schema.conversations
  ADD COLUMN IF NOT EXISTS company_wide boolean NOT NULL DEFAULT false;

DO $$
DECLARE
  company record;
BEGIN
  FOR company IN
    SELECT id, created_at FROM chat_schema.conversations WHERE kind = 'company' ORDER BY created_at, id FOR UPDATE
  LOOP
    -- Mọi người dùng đang hoạt động là thành viên (thêm dòng còn thiếu, mở lại dòng đã rời).
    INSERT INTO chat_schema.members (conversation_id, user_id, role, joined_at)
    SELECT company.id, u.id, 'member', GREATEST(company.created_at, u.created_at)
      FROM core_schema.users u
     WHERE u.status = 'active' AND u.is_active
    ON CONFLICT (conversation_id, user_id) DO UPDATE
      SET left_at = NULL, role = 'member'
      WHERE chat_schema.members.left_at IS NOT NULL;

    -- Dòng đã có (tạo khi người đó lần đầu đọc/tắt thông báo): mốc vào nhóm như cuộc chung cũ tính "chưa đọc" (lúc tạo tài khoản).
    UPDATE chat_schema.members m
       SET joined_at = GREATEST(company.created_at, u.created_at)
      FROM core_schema.users u
     WHERE m.conversation_id = company.id AND u.id = m.user_id;

    -- Người không còn hoạt động không thuộc nhóm (giữ dòng để còn mốc đọc nếu được thêm lại).
    UPDATE chat_schema.members m
       SET left_at = now(), role = 'member'
     WHERE m.conversation_id = company.id AND m.left_at IS NULL
       AND NOT EXISTS (
             SELECT 1 FROM core_schema.users u
              WHERE u.id = m.user_id AND u.status = 'active' AND u.is_active);

    -- Người có quyền quản lý cuộc chung làm trưởng nhóm.
    UPDATE chat_schema.members m
       SET role = 'owner'
     WHERE m.conversation_id = company.id AND m.left_at IS NULL
       AND m.user_id IN (
             SELECT ur.user_id
               FROM core_schema.user_roles ur
               JOIN core_schema.roles r ON r.id = ur.role_id
              WHERE r.key = 'tenant-admin'
             UNION
             SELECT ur.user_id
               FROM core_schema.user_roles ur
               JOIN core_schema.role_permissions rp ON rp.role_id = ur.role_id
               JOIN core_schema.permission_actions pa ON pa.permission_id = rp.permission_id
              WHERE pa.action_key IN ('core.chat.company.manage', 'tenant.manage')
             UNION
             SELECT g.user_id
               FROM core_schema.user_permission_grants g
              WHERE g.action_key IN ('core.chat.company.manage', 'tenant.manage'));

    -- Không ai có quyền: người vào sớm nhất làm trưởng nhóm (nhóm luôn có trưởng nhóm khi còn thành viên).
    IF NOT EXISTS (
      SELECT 1 FROM chat_schema.members WHERE conversation_id = company.id AND left_at IS NULL AND role = 'owner'
    ) THEN
      UPDATE chat_schema.members m
         SET role = 'owner'
       WHERE m.conversation_id = company.id
         AND m.user_id = (
               SELECT earliest.user_id FROM chat_schema.members earliest
                WHERE earliest.conversation_id = company.id AND earliest.left_at IS NULL
                ORDER BY earliest.joined_at, earliest.user_id
                LIMIT 1);
    END IF;

    UPDATE chat_schema.conversations
       SET kind = 'group',
           company_wide = true,
           title = COALESCE(NULLIF(btrim(title), ''), 'Tất cả nội bộ'),
           group_settings = COALESCE(group_settings, '{}'::jsonb) || '{"joinApproval": true}'::jsonb,
           updated_at = now()
     WHERE id = company.id;
  END LOOP;
END
$$;

-- Nhóm chung công ty luôn là nhóm (không gắn cờ cho 1-1 hay cuộc 'company' cũ).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'ck_chat_conversations_company_wide'
       AND conrelid = 'chat_schema.conversations'::regclass
  ) THEN
    ALTER TABLE chat_schema.conversations
      ADD CONSTRAINT ck_chat_conversations_company_wide CHECK (NOT company_wide OR kind = 'group');
  END IF;
END
$$;
