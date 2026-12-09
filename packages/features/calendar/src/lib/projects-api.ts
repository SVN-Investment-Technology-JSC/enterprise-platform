import type { CalendarDispatchProject } from '@enterprise-platform/contracts-calendar';

/**
 * Dự án Workspace người dùng xem được và đang THỰC HIỆN, để gán vào lịch điều xe (hoàn thành, huỷ, tạm dừng, lập kế hoạch không
 * hiện trong ô chọn; chuyến đã gắn dự án từ trước vẫn giữ liên kết). Chỉ đọc mã và tên.
 * Lỗi hoặc chưa bật Workspace thì trả rỗng (không chặn việc điều xe). Xếp theo mã dự án.
 */
export async function loadAllProjects(fetcher?: typeof fetch): Promise<CalendarDispatchProject[]> {
  const rows: CalendarDispatchProject[] = [];
  let total = 0;
  try {
    for (let page = 1; page <= 20; page += 1) {
      const response = await (fetcher ?? fetch)(`/api/workspace/v1/projects?page=${page}&pageSize=60`, { credentials: 'same-origin', cache: 'no-store' });
      if (!response.ok) return [];
      const body = (await response.json()) as { items?: { id: string; code: string; name: string; status?: string }[]; total?: number };
      const items = body.items ?? [];
      total += items.length;
      rows.push(...items.filter((item) => item.status === 'active').map(({ id, code, name }) => ({ id, code, name })));
      if (items.length === 0 || total >= (body.total ?? 0)) break;
    }
  } catch {
    return [];
  }
  return rows.sort((a, b) => a.code.localeCompare(b.code));
}

export const projectLabel = (project: Pick<CalendarDispatchProject, 'code' | 'name'>): string =>
  [project.code, project.name].filter(Boolean).join(' · ') || 'Dự án';
