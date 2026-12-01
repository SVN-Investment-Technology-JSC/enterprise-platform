-- 0021: cấp quyền mặc định của Lịch biểu cho vai trò "Nhân viên mặc định" (key tenant-user).
-- Các action core.calendar.* nằm trong TENANT_PERMISSION_ACTIONS (nhóm "Lịch biểu"). Vai trò mặc định nhận
-- read, create, room.book, view_team (view_team chỉ có tác dụng với người thực sự có cấp dưới hoặc làm trưởng đơn vị);
-- view_all, event.manage, settings do quản trị tenant cấp. Quản trị tenant (tenant.manage) có sẵn mọi action.
-- Action core.* không ánh xạ vào phân hệ nào (MODULE_ACTION_PREFIX) nên không đụng quyền vào phân hệ.
-- Gói quyền có id cố định nên chạy lại không tạo thêm; quản trị đã gỡ gói này khỏi vai trò thì không bị cấp lại
-- (chỉ cấp khi gói chưa tồn tại, giống 0011). Tenant chưa có vai trò tenant-user thì chỉ tạo gói, không gắn vai trò nào.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

DO $$
DECLARE
  pid constant uuid := 'a1000000-0000-4000-8000-000000000021';
BEGIN
  IF EXISTS (SELECT 1 FROM core_schema.permissions WHERE id = pid)
     OR EXISTS (SELECT 1 FROM core_schema.permissions WHERE lower(name) = lower('Lịch biểu (mặc định)')) THEN
    RETURN;
  END IF;
  INSERT INTO core_schema.permissions(id, name, description)
  VALUES (pid, 'Lịch biểu (mặc định)',
          'Xem và tạo lịch của mình, đặt phòng họp, xem lịch cấp dưới. Cấp mặc định cho vai trò Nhân viên mặc định.');
  INSERT INTO core_schema.permission_actions(permission_id, action_key) VALUES
    (pid, 'core.calendar.read'),
    (pid, 'core.calendar.create'),
    (pid, 'core.calendar.room.book'),
    (pid, 'core.calendar.view_team')
  ON CONFLICT DO NOTHING;
  INSERT INTO core_schema.role_permissions(role_id, permission_id)
  SELECT r.id, pid FROM core_schema.roles r WHERE r.key = 'tenant-user'
  ON CONFLICT DO NOTHING;
END $$;
