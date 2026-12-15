import { WORKSPACE_PROJECT_ADMIN_PERMISSION } from '@enterprise-platform/contracts-chat';
import type { ChatDb } from './chat.store.js';

/**
 * Người THẤY MỌI DỰ ÁN (quản trị tenant hoặc giữ `workspace.project.admin`): cùng tập với phạm vi "mọi dự án" của hộp thư chat công việc, tức những người
 * đã thấy số chưa đọc của mọi kênh nên cũng phải nhận thông báo (xem `withProjectAdmins`). Cùng cách xác định vai/quyền với `PostgresRecipientDirectory`.
 */
export const PROJECT_ADMINS_SQL = `SELECT DISTINCT u.id
  FROM core_schema.users u
 WHERE u.status = 'active' AND u.is_active = true
   AND (
     EXISTS (
       SELECT 1 FROM core_schema.user_roles ur
         JOIN core_schema.roles r ON r.id = ur.role_id
         LEFT JOIN core_schema.role_permissions rp ON rp.role_id = r.id
         LEFT JOIN core_schema.permission_actions pa ON pa.permission_id = rp.permission_id
        WHERE ur.user_id = u.id AND (r.key = 'tenant-admin' OR pa.action_key = $1))
     OR EXISTS (SELECT 1 FROM core_schema.user_permission_grants g WHERE g.user_id = u.id AND g.action_key = $1)
   )`;

/** Danh sách đệm theo công ty (theo đối tượng kết nối DB): mỗi tin không phải truy vấn lại. */
export const PROJECT_ADMINS_TTL_MS = 60_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const cache = new WeakMap<object, { readonly at: number; readonly ids: readonly string[] }>();

/**
 * Mã người thấy mọi dự án của công ty có DB `db` (chữ thường), đệm 60 giây. Cố gắng tốt nhất: lỗi (thiếu bảng vai/quyền, DB chậm) thì trả rỗng và KHÔNG đệm,
 * thông báo cho thành viên không bao giờ bị chặn vì việc này.
 */
export async function projectAdminUserIds(db: ChatDb, now: number = Date.now()): Promise<readonly string[]> {
  const cached = cache.get(db);
  if (cached && now - cached.at < PROJECT_ADMINS_TTL_MS) return cached.ids;
  try {
    const result = await db.query<{ id: string }>(PROJECT_ADMINS_SQL, [WORKSPACE_PROJECT_ADMIN_PERMISSION]);
    const ids = result.rows.map((row) => String(row.id).toLowerCase()).filter((id) => UUID.test(id));
    cache.set(db, { at: now, ids });
    return ids;
  } catch {
    return [];
  }
}
