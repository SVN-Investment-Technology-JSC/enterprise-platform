-- 0044: cấp sẵn `social.read` và `social.post.write` (Mạng nội bộ) cho mọi vai trò hiện có và người dùng chưa có vai trò nào.
-- Mạng nội bộ mở cho mọi thành viên của tenant (xem, đăng bài, bình luận) dù chưa được cấp quyền, nên hai quyền này chưa có tác
-- dụng. Từ nay quản trị tenant có thể bật cài đặt "Chỉ người được cấp quyền mới xem và đăng bài" (mặc định TẮT, hành vi cũ giữ
-- nguyên); khi bật, hai quyền này mới thật sự quyết định. Cấp sẵn ở đây để lúc bật không ai đang dùng bị khoá.
-- Làm giống 0040: tạo gói quyền "Mạng nội bộ (mặc định)" có id cố định và gắn cho MỌI vai trò hiện có; người dùng đang hoạt động
-- mà chưa có vai trò nào được cấp thẳng hai quyền. Quản trị tenant tự gỡ gói khỏi vai trò không nên đăng bài (màn Phân quyền).
-- Chỉ tạo khi chưa tồn tại: chạy lại hay tạo tenant mới không cấp lại thứ quản trị đã gỡ. Người dùng và vai trò tạo sau này
-- không tự có hai quyền này; quản trị cấp khi cần (chỉ ảnh hưởng khi cờ trên được bật).
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

DO $$
DECLARE
  pid constant uuid := 'a1000000-0000-4000-8000-000000000044';
BEGIN
  IF EXISTS (SELECT 1 FROM core_schema.permissions WHERE id = pid)
     OR EXISTS (SELECT 1 FROM core_schema.permissions WHERE lower(name) = lower('Mạng nội bộ (mặc định)')) THEN
    RETURN;
  END IF;
  INSERT INTO core_schema.permissions(id, name, description)
  VALUES (pid, 'Mạng nội bộ (mặc định)',
          'Xem bảng tin, đăng bài, bình luận và phản ứng trên Mạng nội bộ. Cấp sẵn cho mọi vai trò có từ trước; chỉ có tác dụng khi quản trị tenant bật "Chỉ người được cấp quyền mới xem và đăng bài". Gỡ khỏi vai trò không nên dùng Mạng nội bộ.');
  INSERT INTO core_schema.permission_actions(permission_id, action_key)
  VALUES (pid, 'social.read'), (pid, 'social.post.write')
  ON CONFLICT DO NOTHING;
  INSERT INTO core_schema.role_permissions(role_id, permission_id)
  SELECT r.id, pid FROM core_schema.roles r
  ON CONFLICT DO NOTHING;
  INSERT INTO core_schema.user_permission_grants(user_id, action_key, granted_by)
  SELECT u.id, a.action_key, NULL
    FROM core_schema.users u
    CROSS JOIN (VALUES ('social.read'), ('social.post.write')) AS a(action_key)
   WHERE u.status = 'active' AND u.is_active = true
     AND NOT EXISTS (SELECT 1 FROM core_schema.user_roles ur WHERE ur.user_id = u.id)
  ON CONFLICT DO NOTHING;
END $$;
