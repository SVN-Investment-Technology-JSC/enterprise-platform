-- 0040: quyền riêng `core.chat.call.record` (ghi âm cuộc gọi và cuộc họp trên máy mình).
-- Trước đây ai đang trong cuộc gọi cũng ghi âm được (chỉ có cờ gói `feature.call_recording`). Từ nay API kiểm thêm quyền này.
-- Để KHÔNG ai đang ghi âm được bỗng bị chặn: tạo gói quyền "Ghi âm cuộc gọi (mặc định)" và gắn cho MỌI vai trò hiện có;
-- người dùng đang hoạt động mà chưa có vai trò nào thì được cấp thẳng quyền này. Quản trị tenant tự gỡ gói khỏi vai trò
-- không nên ghi âm (màn Phân quyền). Quản trị tenant luôn có sẵn mọi quyền.
-- Gói có id cố định và chỉ tạo khi chưa tồn tại (giống 0021): chạy lại hay tạo tenant mới không cấp lại thứ quản trị đã gỡ.
-- Người dùng tạo sau này không tự có quyền ghi âm; quản trị cấp qua vai trò khi cần.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

DO $$
DECLARE
  pid constant uuid := 'a1000000-0000-4000-8000-000000000040';
BEGIN
  IF EXISTS (SELECT 1 FROM core_schema.permissions WHERE id = pid)
     OR EXISTS (SELECT 1 FROM core_schema.permissions WHERE lower(name) = lower('Ghi âm cuộc gọi (mặc định)')) THEN
    RETURN;
  END IF;
  INSERT INTO core_schema.permissions(id, name, description)
  VALUES (pid, 'Ghi âm cuộc gọi (mặc định)',
          'Ghi âm cuộc gọi và cuộc họp trên máy mình. Cấp sẵn cho mọi vai trò có từ trước để giữ hành vi cũ; gỡ khỏi vai trò không nên ghi âm.');
  INSERT INTO core_schema.permission_actions(permission_id, action_key)
  VALUES (pid, 'core.chat.call.record')
  ON CONFLICT DO NOTHING;
  INSERT INTO core_schema.role_permissions(role_id, permission_id)
  SELECT r.id, pid FROM core_schema.roles r
  ON CONFLICT DO NOTHING;
  INSERT INTO core_schema.user_permission_grants(user_id, action_key, granted_by)
  SELECT u.id, 'core.chat.call.record', NULL
    FROM core_schema.users u
   WHERE u.status = 'active' AND u.is_active = true
     AND NOT EXISTS (SELECT 1 FROM core_schema.user_roles ur WHERE ur.user_id = u.id)
  ON CONFLICT DO NOTHING;
END $$;
