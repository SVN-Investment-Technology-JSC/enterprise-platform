import type { CalendarDispatchProject } from '@enterprise-platform/contracts-calendar';

/**
 * TOÀN BỘ dự án Workspace người dùng xem được (kể cả đã hoàn thành hay đã huỷ), để gán vào lịch điều xe. Chỉ đọc mã và tên.
 * Lỗi hoặc chưa bật Workspace thì trả rỗng (không chặn việc điều xe). Xếp theo mã dự án.
 */
export async function loadAllProjects(fetcher?: typeof fetch): Promise<CalendarDispatchProject[]> {
  const rows: CalendarDispatchProject[] = [];
  try {
    for (let page = 1; page <= 20; page += 1) {
      const response = await (fetcher ?? fetch)(`/api/workspace/v1/projects?page=${page}&pageSize=60`, { credentials: 'same-origin', cache: 'no-store' });
      if (!response.ok) return [];
      const body = (await response.json()) as { items?: { id: string; code: string; name: string }[]; total?: number };
      const items = body.items ?? [];
      rows.push(...items.map(({ id, code, name }) => ({ id, code, name })));
      if (items.length === 0 || rows.length >= (body.total ?? 0)) break;
    }
  } catch {
    return [];
  }
  return rows.sort((a, b) => a.code.localeCompare(b.code));
}

export const projectLabel = (project: Pick<CalendarDispatchProject, 'code' | 'name'>): string =>
  [project.code, project.name].filter(Boolean).join(' · ') || 'Dự án';
