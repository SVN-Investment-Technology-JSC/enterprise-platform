import { authFetch } from '@enterprise-platform/shared-ui';

/**
 * **Đọc** dữ liệu Workspace từ trình duyệt, bằng chính phiên người dùng.
 *
 * Chỉ có lời gọi GET: dự án người dùng tham gia, thành viên, danh bạ, quyền
 * tài chính. Quy trình không ghi gì sang Workspace — công việc của đơn gắn dự
 * án do Workspace tự tạo khi nhận sự kiện `procedure.instance.workspace_link_requested`.
 *
 * Kiểu dữ liệu khai tại chỗ thay vì import `contracts-workspace`: gói
 * `feature-procedure-engine` không phụ thuộc vào hợp đồng của module khác.
 */

const API = '/api/workspace/v1';

/** Trần số dòng mỗi trang, khớp `MAX_PAGE_SIZE` của Workspace. */
const PAGE_SIZE = 60;
const MAX_PAGES = 20;

/** Vai trò dự án được tạo công việc (Workspace yêu cầu tối thiểu `member`). */
const WRITER_ROLES = new Set(['owner', 'manager', 'member']);

/** Giao việc cho người khác cần `manager` trở lên, khớp quy tắc ở Workspace. */
const ASSIGNER_ROLES = new Set(['owner', 'manager']);

/** Tên trạng thái dự án để hiện cạnh dự án trong ô chọn; trạng thái lạ thì hiện nguyên mã. Chỉ để hiển thị, không chặn. */
export const PROJECT_STATUS_LABEL: Readonly<Record<string, string>> = {
  planning: 'Đang lập kế hoạch',
  active: 'Đang thực hiện',
  on_hold: 'Tạm dừng',
  completed: 'Hoàn thành',
  cancelled: 'Đã huỷ',
};

/** Nhãn trạng thái của dự án; không có trạng thái thì trả `undefined`. */
export function projectStatusLabel(status?: string): string | undefined {
  return status ? (PROJECT_STATUS_LABEL[status] ?? status) : undefined;
}

/** Dự án đã đóng thì không nhận việc mới. */
const CLOSED_STATUSES = new Set(['completed', 'cancelled']);

export const WORK_ITEM_PRIORITY_OPTIONS = [
  { value: 'low', label: 'Thấp' },
  { value: 'normal', label: 'Bình thường' },
  { value: 'high', label: 'Cao' },
  { value: 'urgent', label: 'Khẩn cấp' },
] as const;

export type WorkItemPriority = (typeof WORK_ITEM_PRIORITY_OPTIONS)[number]['value'];

/**
 * Loại công việc mở được theo quy trình. Không có "Nhóm công việc": Workspace
 * chỉ coi nhóm là vỏ chứa việc con, không cho nó chạy theo quy trình.
 */
export const WORK_ITEM_TYPE_OPTIONS = [
  { value: 'task', label: 'Công việc' },
  { value: 'milestone', label: 'Cột mốc' },
] as const;

export type WorkItemType = (typeof WORK_ITEM_TYPE_OPTIONS)[number]['value'];

export interface RelatedProject {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  /** Trạng thái dự án bên Workspace, chỉ để hiện cạnh tên dự án. */
  readonly status?: string;
  /** Được giao việc cho người khác, không chỉ cho chính mình. */
  readonly canAssignOthers: boolean;
  /** Được thêm thành viên vào dự án (vd người submit của đơn tạo hộ chưa thuộc dự án). */
  readonly canManageMembers: boolean;
}

export interface ProjectPerson {
  readonly userId: string;
  readonly displayName: string;
}

/** Các trường của form tạo công việc bên Workspace, trừ tên (lấy từ tên đơn). */
export interface ProjectWorkItemInput {
  readonly projectId: string;
  readonly itemType?: WorkItemType;
  readonly description?: string;
  readonly priority?: WorkItemPriority;
  readonly assigneeUserId?: string;
  readonly plannedStart?: string;
  readonly plannedEnd?: string;
  readonly estimateHours?: number;
  /** Công việc cha trong dự án; bỏ trống nghĩa là đặt ở gốc dự án. */
  readonly parentId?: string;
}

/** Một công việc trong dự án, cho ô chọn "Công việc cha" (cây WBS). */
export interface ProjectWorkItemOption {
  readonly id: string;
  readonly code: string;
  readonly title: string;
  readonly depth: number;
  /** Công việc cha trong cây; vắng là công việc ở gốc dự án. */
  readonly parentId?: string;
  /** Đã đóng (xong / huỷ): không nhận việc con mới, chỉ hiện để giữ cấu trúc cây khi có việc con còn mở. */
  readonly closed?: boolean;
}

interface ProjectRow {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly status?: string;
  readonly myRole?: string;
  /** Quyền theo vai trò do tenant cấu hình; server cũ chưa trả thì dựa vào `myRole`. */
  readonly myPermissions?: readonly string[];
}

function canWrite(row: ProjectRow): boolean {
  if (!row.myPermissions) return WRITER_ROLES.has(row.myRole ?? '');
  return (
    row.myPermissions.includes('project.update_all') ||
    row.myPermissions.includes('project.update_related')
  );
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await authFetch(`${API}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
  });
  if (!response.ok) {
    // Workspace trả thông điệp tiếng Việt kèm mã lỗi; chuyển nguyên.
    const body = (await response.json().catch(() => ({}))) as { message?: string };
    throw new Error(body.message ?? `Workspace trả về HTTP ${response.status}.`);
  }
  return (await response.json()) as T;
}

/**
 * Ngân sách còn lại của dự án (ngân sách trừ chi phí dự kiến, `budgetVariance` của Workspace) để form phân bổ CẢNH BÁO khi số
 * tiền vượt; không chặn. Người không được xem tài chính dự án, dự án chưa đặt ngân sách, hay Workspace lỗi: trả null (không
 * cảnh báo).
 */
export async function loadProjectBudgetRoom(projectId: string): Promise<number | null> {
  try {
    const finance = await request<{ budgetVariance?: number | null }>(`/projects/${encodeURIComponent(projectId)}/finance`, { cache: 'no-store' });
    return typeof finance.budgetVariance === 'number' ? finance.budgetVariance : null;
  } catch {
    return null;
  }
}

/**
 * Dự án mà người này **tham gia**, tạo được việc và đang **thực hiện** (dự án hoàn thành, huỷ, tạm dừng hay đã lưu trữ thì
 * `project-options` không trả, Workspace cũng từ chối). Đường cũ lật trang cũng lọc lại cùng luật.
 *
 * Quản trị tenant thấy mọi dự án ở Workspace, nhưng danh sách này chỉ lấy dự
 * án có `myRole` — tức đúng các dự án họ là thành viên. Workspace chưa bật
 * hoặc lỗi mạng thì trả mảng rỗng: vẫn tạo được đơn, chỉ là không gắn dự án.
 *
 * Không nhớ kết quả: form tạo đơn và hộp đổi dự án gọi lại mỗi lần mở, để dự án
 * vừa đổi trạng thái bên Workspace hiện đúng ngay mà không phải tải lại trang.
 */
export async function loadRelatedProjects(): Promise<RelatedProject[]> {
  let rows: ProjectRow[];
  try {
    // Một lượt `project-options` (mã, tên, vai, quyền; không thống kê) thay cho lật từng trang danh sách dự án đầy đủ.
    rows = (await request<{ items?: ProjectRow[] }>('/project-options', { cache: 'no-store' })).items ?? [];
  } catch {
    rows = await fetchRelatedProjectPages();
  }
  return rows
    .filter((row) => row.status === 'active' && row.myRole && canWrite(row))
    .map((row) => ({
      id: row.id,
      code: row.code,
      name: row.name,
      ...(row.status ? { status: row.status } : {}),
      canAssignOthers: row.myPermissions
        ? row.myPermissions.includes('project.update_all')
        : ASSIGNER_ROLES.has(row.myRole ?? ''),
      canManageMembers: row.myPermissions
        ? row.myPermissions.includes('project.manage_members')
        : ASSIGNER_ROLES.has(row.myRole ?? ''),
    }))
    .sort((left, right) => left.code.localeCompare(right.code));
}

/** Đường cũ khi Workspace chưa có `project-options`: lật từng trang danh sách dự án. */
async function fetchRelatedProjectPages(): Promise<ProjectRow[]> {
  const rows: ProjectRow[] = [];
  try {
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const body = await request<{ items?: ProjectRow[]; total?: number }>(
        `/projects?page=${page}&pageSize=${PAGE_SIZE}`,
        { cache: 'no-store' },
      );
      const items = body.items ?? [];
      rows.push(...items);
      if (items.length === 0 || rows.length >= (body.total ?? 0)) break;
    }
  } catch {
    return [];
  }
  return rows;
}

/**
 * Dự án của một công việc Workspace (đọc bằng phiên người dùng). Hồ sơ mở từ
 * công việc "Theo quy trình" không lưu dự án, nên hồ sơ điều chỉnh tra ở đây.
 */
export async function loadWorkItemProjectId(workItemId: string): Promise<string | undefined> {
  try {
    const item = await request<{ projectId?: string }>(
      `/work-items/${encodeURIComponent(workItemId)}`,
      { cache: 'no-store' },
    );
    return item.projectId;
  } catch {
    return undefined;
  }
}

/**
 * Danh sách công việc của một dự án (phẳng, kèm `parentId` để dựng cây WBS), cho ô chọn "Công việc cha".
 * Công việc đã đóng vẫn trả về nhưng đánh dấu `closed` (không chọn được, chỉ giữ cấu trúc cây).
 * Lỗi mạng / Workspace tắt thì trả mảng rỗng: vẫn tạo được đơn, chỉ là không gắn công việc cha.
 */
export async function loadProjectWorkItems(projectId: string): Promise<ProjectWorkItemOption[]> {
  try {
    const body = await request<{
      items?: {
        id: string;
        code: string;
        title: string;
        depth?: number;
        status?: string;
        parentId?: string | null;
      }[];
    }>(`/projects/${projectId}/work-items`, { cache: 'no-store' });
    return (body.items ?? []).map((item) => ({
      id: item.id,
      code: item.code,
      title: item.title,
      depth: item.depth ?? 0,
      ...(item.parentId ? { parentId: item.parentId } : {}),
      // Công việc đã đóng không nhận việc con mới.
      ...(item.status && CLOSED_STATUSES.has(item.status) ? { closed: true } : {}),
    }));
  } catch {
    return [];
  }
}

/** Thành viên dự án kèm tên hiển thị, cho ô "Người phụ trách". */
export async function loadProjectPeople(projectId: string): Promise<ProjectPerson[]> {
  const [members, directory] = await Promise.all([
    request<{ items?: { userId: string }[] }>(`/projects/${projectId}/members`, {
      cache: 'no-store',
    }),
    request<{ people?: ProjectPerson[] }>('/directory', { cache: 'no-store' }).catch(() => ({
      people: [] as ProjectPerson[],
    })),
  ]);
  const names = new Map((directory.people ?? []).map((person) => [person.userId, person.displayName]));
  return (members.items ?? []).map((member) => ({
    userId: member.userId,
    displayName: names.get(member.userId) ?? member.userId,
  }));
}

/**
 * Tên hồ sơ gắn công việc: `[mã dự án]-[mã công việc]-[tên]`, ví dụ
 * `EVN-CV013-Mua cáp Anten`.
 *
 * Mã công việc bỏ gạch nối (mã cũ `CV-012` → `CV012`). Workspace ghép cùng
 * format khi mở hồ sơ từ công việc (`procedureTitleFor`) — giữ hai nơi khớp
 * nhau.
 */
export function procedureNameFor(projectCode: string, itemCode: string, name: string): string {
  return [projectCode, itemCode.replace(/-/g, ''), name].filter(Boolean).join('-');
}
