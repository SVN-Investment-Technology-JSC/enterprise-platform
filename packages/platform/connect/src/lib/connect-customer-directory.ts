import type { ConnectCustomerDirectorySetting, ConnectDirectoryOptions, ConnectDirectoryPerson } from '@enterprise-platform/contracts-connect';
import { expandUnitIds, membersOfUnits } from '@enterprise-platform/platform-data-scope';
import type { Db } from './connect-store.js';

/**
 * "Danh bạ hiển thị cho khách" (đợt 3, cài đặt `invite_group_settings.customerDirectory`): khi khách tạo nhóm, phần "Phía <DN>" có thêm những nhân viên công ty cho
 * hiện (phòng ban cả nhánh + người cụ thể) kèm chức danh, phòng ban. Không trả email, số điện thoại hay sơ đồ tổ chức.
 */

const DIRECTORY_USERS_MAX = 500;
const missing = (error: unknown): boolean => ['42P01', '42703'].includes(String((error as { code?: string } | null)?.code ?? ''));

/** Mã nhân viên của danh bạ (người chọn thẳng + mọi người đang giữ chức danh trong nhánh của các phòng ban đã chọn). */
export async function customerDirectoryUserIds(db: Db, setting: ConnectCustomerDirectorySetting): Promise<string[]> {
  const ids = new Set(setting.userIds);
  if (setting.unitIds.length > 0) {
    try {
      const units = await expandUnitIds(db, setting.unitIds);
      for (const id of (await membersOfUnits(db, units)).userIds) ids.add(id);
    } catch (error) {
      if (!missing(error)) throw error;
    }
  }
  return [...ids].slice(0, DIRECTORY_USERS_MAX);
}

/** Tên + chức danh + phòng ban của nhân viên đang hoạt động (theo phân công còn hiệu lực đầu tiên); thứ tự theo tên. */
export async function directoryPeople(db: Db, userIds: readonly (string | null | undefined)[]): Promise<ConnectDirectoryPerson[]> {
  const ids = [...new Set(userIds.filter((id): id is string => typeof id === 'string' && id.length > 0))];
  if (ids.length === 0) return [];
  const sql = (withJobs: boolean) => `
    SELECT u.id, coalesce(nullif(trim(u.full_name), ''), u.email, 'Nhân viên') AS name, ${withJobs ? 'j.job_title, j.unit_name' : 'NULL::text AS job_title, NULL::text AS unit_name'}
      FROM core_schema.users u
      ${withJobs ? `LEFT JOIN LATERAL (
        SELECT pos.name AS job_title, unit.name AS unit_name
          FROM core_schema.organization_node_assignments a
          JOIN core_schema.organization_nodes pos ON pos.id = a.node_id AND pos.category = 'position' AND pos.deleted_at IS NULL
          LEFT JOIN core_schema.organization_nodes unit ON unit.id = pos.parent_id AND unit.deleted_at IS NULL
         WHERE (a.user_id = u.id OR a.employee_id IN (SELECT e.id FROM core_schema.employees e WHERE e.user_id = u.id AND e.deleted_at IS NULL))
           AND a.deleted_at IS NULL AND a.status = 'active' AND (a.start_date IS NULL OR a.start_date <= CURRENT_DATE) AND (a.end_date IS NULL OR a.end_date >= CURRENT_DATE)
         ORDER BY unit.name NULLS LAST, pos.name LIMIT 1) j ON true` : ''}
     WHERE u.id = ANY($1::uuid[]) AND u.status = 'active' AND u.is_active = true`;
  let rows: Array<{ id: string; name: string; job_title: string | null; unit_name: string | null }>;
  try {
    rows = (await db.query<{ id: string; name: string; job_title: string | null; unit_name: string | null }>(sql(true), [ids])).rows;
  } catch (error) {
    if (!missing(error)) throw error;
    rows = (await db.query<{ id: string; name: string; job_title: string | null; unit_name: string | null }>(sql(false), [ids])).rows;
  }
  return rows
    .map((row) => ({ id: row.id, displayName: row.name, jobTitle: row.job_title?.trim() || null, unitName: row.unit_name?.trim() || null }))
    .sort((a, b) => a.displayName.localeCompare(b.displayName, 'vi'));
}

/** Phòng ban và nhân viên để quản trị chọn "Danh bạ hiển thị cho khách" (Cài đặt Khách hàng). */
export async function directoryOptions(db: Db): Promise<ConnectDirectoryOptions> {
  let units: ConnectDirectoryOptions['units'] = [];
  try {
    units = (await db.query<{ id: string; name: string; parent_id: string | null }>(
      `SELECT id, name, parent_id FROM core_schema.organization_nodes WHERE category = 'unit' AND deleted_at IS NULL ORDER BY name LIMIT 500`,
    )).rows.map((row) => ({ id: row.id, name: row.name, parentId: row.parent_id }));
  } catch (error) {
    if (!missing(error)) throw error;
  }
  const people = (await db.query<{ id: string }>(`SELECT id FROM core_schema.users WHERE status = 'active' AND is_active = true ORDER BY full_name LIMIT 1000`)).rows.map((row) => row.id);
  return { units, people: await directoryPeople(db, people) };
}
