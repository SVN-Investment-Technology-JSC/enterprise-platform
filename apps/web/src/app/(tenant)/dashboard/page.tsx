import { HOME_HERO_DEFAULTS, type AuthenticatedPrincipal, type HomeHeroResponse } from '@enterprise-platform/contracts-identity';
import type { UniversalTaskDto } from '@enterprise-platform/contracts-task-approval';
import { UserAvatar } from '@enterprise-platform/feature-chat';
import { isLauncherOnlyModule } from '@enterprise-platform/feature-module-shell';
import { ChevronRight } from 'lucide-react';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import type { ReactNode } from 'react';
import { CollapsibleGroup } from '../collapsible-group';
import {
  ApplicationsQuickIcon,
  ApprovalsCardIcon,
  CalendarCardIcon,
  CorrespondenceCardIcon,
  FinanceTasksCardIcon,
  MaintenanceIncidentsCardIcon,
  OrganizationQuickIcon,
  ProcedureTasksCardIcon,
  UsersQuickIcon,
  WorkTodoCardIcon,
  OpsBadgeIcon,
} from './dashboard-slot-icons';
import { HomeHeroBanner, HomeHeroButton, HomeHeroStrong } from './home-hero-banner';
import { RefreshOnFocus } from './refresh-on-focus';
import { SystemAnnouncementDialog } from './system-announcement-dialog';
import { PlanLimitBanner } from '../plan/plan-limit-banner';

type Module = {
  key: string;
  name: string;
  description: string;
  launchUrl: string;
  version: string;
  status: string;
};
type Procedure = {
  instances?: {
    id: string;
    code: string;
    title: string;
    status: string;
    definitionName?: string;
    assetCode?: string;
    managerName?: string;
    currentStepId?: string;
    steps?: {
      id: string;
      name: string;
      currentRoleStage?: string | null;
      assignments?: { role: string; subjectLabel?: string }[];
    }[];
    authorization?: {
      availableActions?: string[];
      myRoles?: string[];
      currentRoleStage?: string | null;
      /** Phần của người này ở bước hiện tại (server tính): tới lượt, sắp tới lượt, hay đã xong phần mình. */
      currentStepPart?: 'act' | 'upcoming' | 'done';
    };
  }[];
  definitions?: { status: string }[];
};
type Maintenance = {
  metrics?: {
    activeSchedules: number;
    upcomingOccurrences: number;
    openIncidents: number;
  };
  occurrences?: {
    id: string;
    code?: string;
    title: string;
    kind: string;
    status: string;
    assetCode: string;
    assetName?: string;
    priority: string;
    assigneeId?: string;
    assigneeName?: string;
    createdBy?: string;
    dueAt: string;
  }[];
};
/** Phần của `GET /api/workspace/v1/my-work` mà trang chủ dùng. */
type WorkspaceWork = {
  items?: {
    item: {
      id: string;
      projectId: string;
      code: string;
      title: string;
      status: string;
      priority: string;
      plannedEnd?: string;
    };
    bucket: string;
    projectCode: string;
    projectName: string;
  }[];
  standaloneTasks?: {
    task: { id: string; code: string; title: string; status: string; priority: string; dueDate?: string };
    bucket: string;
    myRole: string;
    awaitingMyApproval: boolean;
  }[];
  todayEvents?: {
    eventId: string;
    title: string;
    startAt: string;
    endAt: string;
    allDay: boolean;
    location?: string;
    projectId?: string;
  }[];
};
/** Phần của `GET /api/platform/v1/calendar/items` mà trang chủ dùng. */
type CalendarDay = {
  items: {
    key: string;
    refId: string | null;
    occurrenceStart: string | null;
    title: string;
    startAt: string;
    endAt: string;
    allDay: boolean;
    roomName: string | null;
  }[];
};
/** Phần của `GET /api/correspondence/v1/letters` mà trang chủ dùng. */
type Letters = {
  items: { id: string; subject: string; displayNo: string; senderOrg: string; dueOn?: string; stageLabel: string }[];
};
/** Phần của `GET /api/finance/v1/my-tasks` mà trang chủ dùng (hợp đồng đầy đủ: `FinanceMyTasks`). */
type FinanceTasks = {
  canProcess: boolean;
  total: number;
  items: {
    id: string;
    kind: 'RECEIPT' | 'PAYMENT' | 'TRANSFER';
    task: 'to-approve' | 'to-post';
    code: string;
    title: string;
    createdByName: string | null;
    amount: number | null;
    voucherDate: string;
    path: string;
  }[];
  groups: { kind: 'RECEIPT' | 'PAYMENT' | 'TRANSFER'; task: 'to-approve' | 'to-post'; total: number; path: string }[];
};
type Warehouse = { code: string; isActive: boolean };
type Material = {
  id: string;
  code: string;
  name: string;
  minStock: number;
  isActive: boolean;
};
type MaterialInventory = { materialId: string; available: number };

/** Số dòng mỗi nhóm việc; còn nữa thì có link mở module để xem đủ. */
const GROUP_ROWS = 5;

/**
 * Link từ trang chủ vào một việc cần xử lý mang theo `returnTo`: xử lý xong (duyệt, hoàn thành…) module
 * tự quay về trang chủ.
 */
const RETURN_HOME = `returnTo=${encodeURIComponent('/dashboard')}`;

/** Thứ tự trong "Hồ sơ cần bạn xử lý": tới lượt bạn, rồi sắp tới lượt, rồi đã xong phần mình. */
const DESK_PART_ORDER = { act: 0, upcoming: 1, done: 2 } as const;

type ProcedureInstanceRow = NonNullable<Procedure['instances']>[number];

/** Ghi chú cho hồ sơ chưa tới lượt / đã xong phần mình: đang chờ vai nào, ai giữ (nhãn chụp lúc công bố quy trình). */
function procedureDeskNote(item: ProcedureInstanceRow, part: 'act' | 'upcoming' | 'done'): string | undefined {
  if (part === 'act') return undefined;
  const stage = item.authorization?.currentRoleStage;
  const current = item.steps?.find((step) => step.id === item.currentStepId);
  const labels = [
    ...new Set(
      (current?.assignments ?? [])
        .filter((assignment) => assignment.role === stage)
        .map((assignment) => assignment.subjectLabel?.trim())
        .filter((label): label is string => Boolean(label)),
    ),
  ];
  const waiting = stage ? (labels.length ? `vai ${stage}: ${labels.join(', ')}` : `vai ${stage}`) : 'người cùng bước';
  return part === 'done'
    ? `Đã xử lý phần của bạn · chờ ${waiting}`
    : `Sắp tới lượt bạn · đang chờ ${waiting}`;
}

const FINANCE_KIND_LABEL = { RECEIPT: 'Phiếu thu', PAYMENT: 'Phiếu chi', TRANSFER: 'Lệnh chuyển tiền' } as const;
const FINANCE_TASK_LABEL = { 'to-approve': 'Chờ duyệt', 'to-post': 'Chờ ghi sổ' } as const;
const VN_MONEY = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 2 });

/** Thứ tự nhóm hạn của "Công việc cần xử lý": quá hạn lên đầu. */
const BUCKET_ORDER = ['overdue', 'today', 'this_week', 'later', 'no_due'];

const WORK_PRIORITY: Record<string, { label: string; dot: string }> = {
  urgent: { label: 'Khẩn', dot: 'bg-red-600 shadow-[0_0_0_4px_rgba(220,38,38,.12)]' },
  high: { label: 'Cao', dot: 'bg-red-500 shadow-[0_0_0_4px_rgba(239,68,68,.12)]' },
  normal: { label: 'Bình thường', dot: 'bg-amber-500 shadow-[0_0_0_4px_rgba(245,158,11,.12)]' },
  low: { label: 'Thấp', dot: 'bg-sky-400 shadow-[0_0_0_4px_rgba(56,189,248,.12)]' },
};

const WORK_STATUS: Record<string, { label: string; className: string }> = {
  todo: { label: 'Chưa làm', className: 'bg-slate-100 text-slate-700' },
  in_progress: { label: 'Đang làm', className: 'bg-blue-50 text-blue-700' },
  review: { label: 'Chờ duyệt', className: 'bg-[#fff6d6] text-[#8a6400]' },
  blocked: { label: 'Vướng mắc', className: 'bg-red-50 text-red-700' },
};

const BUCKET_LABEL: Record<string, string> = {
  overdue: 'Quá hạn',
  today: 'Hôm nay',
  this_week: 'Tuần này',
  later: 'Sau này',
  no_due: 'Chưa có hạn',
};

const PRIORITY_LABELS: Record<string, { label: string; dot: string }> = {
  High: { label: 'Cao', dot: 'bg-red-500 shadow-[0_0_0_4px_rgba(239,68,68,.12)]' },
  Normal: { label: 'Bình thường', dot: 'bg-amber-500 shadow-[0_0_0_4px_rgba(245,158,11,.12)]' },
  Low: { label: 'Thấp', dot: 'bg-sky-400 shadow-[0_0_0_4px_rgba(56,189,248,.12)]' },
};

const VN_DATE = new Intl.DateTimeFormat('vi-VN', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  timeZone: 'Asia/Ho_Chi_Minh',
});
const VN_WEEKDAY_DATE = new Intl.DateTimeFormat('vi-VN', {
  weekday: 'long',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  timeZone: 'Asia/Ho_Chi_Minh',
});

const VN_TIME = new Intl.DateTimeFormat('vi-VN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' });
/** Ngày theo giờ Việt Nam, dạng yyyy-mm-dd. */
const VN_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' });

/** `09:00 - 10:00`; lịch qua nhiều ngày thì kèm ngày. */
function eventTime(startAt: string, endAt: string): string {
  const [start, end] = [new Date(startAt), new Date(endAt)];
  const sameDay = VN_DAY.format(start) === VN_DAY.format(end);
  return [start, end]
    .map((at) => (sameDay ? VN_TIME.format(at) : `${VN_TIME.format(at)} ${VN_DAY.format(at).split('-').reverse().slice(0, 2).join('/')}`))
    .join(' - ');
}

async function read<T>(url: string, cookie: string): Promise<T | undefined> {
  try {
    const res = await fetch(url, { headers: { cookie }, cache: 'no-store' });
    return res.ok ? ((await res.json()) as T) : undefined;
  } catch {
    return undefined;
  }
}

/** Ghép các vế bằng dấu phẩy, vế cuối nối bằng "và". */
function joinClauses(parts: ReactNode[]): ReactNode {
  return parts.map((part, index) => (
    <span key={index}>
      {index === 0 ? null : index === parts.length - 1 ? ' và ' : ', '}
      {part}
    </span>
  ));
}

export default async function TenantPortalPage() {
  const cookie = (await cookies()).toString(),
    api = process.env.API_BASE_URL ?? 'http://localhost:3333';
  const [me, modulesRes] = await Promise.all([
    fetch(`${api}/api/auth/v1/me`, { headers: { cookie }, cache: 'no-store' }),
    fetch(`${api}/api/platform/v1/modules`, {
      headers: { cookie },
      cache: 'no-store',
    }),
  ]);
  if (!me.ok || !modulesRes.ok) redirect('/');
  const principal = (await me.json()) as AuthenticatedPrincipal;
  if (principal.kind === 'platform-admin') redirect('/platform');
  const modules = ((await modulesRes.json()) as Module[]).filter(
    (item) => item.status === 'active' && !isLauncherOnlyModule(item.key),
  ),
    manager = principal.permissions.includes('tenant.manage');
  const has = (key: string) => modules.some((item) => item.key === key);
  const inventoryApi =
    process.env.INVENTORY_API_BASE_URL ?? 'http://localhost:3336';
  const hrmApi = process.env.HRM_API_BASE_URL ?? 'http://localhost:3339';
  const now = new Date();
  const today = VN_DAY.format(now);
  const tomorrow = VN_DAY.format(now.getTime() + 24 * 60 * 60 * 1000);
  const [heroPrefs, procedure, maintenance, warehouses, materials, workspace, hrmTasksRes, calendar, letters, financeTasksRes] =
    await Promise.all([
      // Tuỳ chỉnh khối chào của người dùng; lỗi thì dùng mặc định (đã đạt tương phản).
      read<HomeHeroResponse>(`${api}/api/platform/v1/home-hero`, cookie),
      has('procedure-engine')
        ? read<Procedure>(
          `${process.env.PROCEDURE_API_BASE_URL ?? 'http://localhost:3334'}/api/procedure/v1/workspace`,
          cookie,
        )
        : Promise.resolve(undefined),
      has('maintenance')
        ? read<Maintenance>(
          `${process.env.MAINTENANCE_API_BASE_URL ?? 'http://localhost:3335'}/api/maintenance/v1/workspace`,
          cookie,
        )
        : Promise.resolve(undefined),
      has('inventory')
        ? read<Warehouse[]>(
          `${inventoryApi}/api/inventory/v1/warehouses`,
          cookie,
        )
        : Promise.resolve(undefined),
      has('inventory')
        ? read<Material[]>(`${inventoryApi}/api/inventory/v1/materials`, cookie)
        : Promise.resolve(undefined),
      has('workspace')
        ? read<WorkspaceWork>(
          `${process.env.WORKSPACE_API_BASE_URL ?? 'http://localhost:3337'}/api/workspace/v1/my-work`,
          cookie,
        )
        : Promise.resolve(undefined),
      has('hrm')
        ? read<{ data: UniversalTaskDto[]; total: number }>(
          `${hrmApi}/api/hrm/v1/tasks/pending?limit=${GROUP_ROWS}`,
          cookie,
        )
        : Promise.resolve(undefined),
      read<CalendarDay>(`${api}/api/platform/v1/calendar/items?sources=EVENT&from=${today}&to=${tomorrow}`, cookie),
      has('correspondence')
        ? read<Letters>(
          `${process.env.CORRESPONDENCE_API_BASE_URL ?? 'http://localhost:3345'}/api/correspondence/v1/letters?box=mine`,
          cookie,
        )
        : Promise.resolve(undefined),
      // Phiếu thu, chi, chuyển tiền chờ bạn duyệt hoặc ghi sổ; API Tài chính tự kiểm quyền theo loại phiếu.
      has('finance')
        ? read<FinanceTasks>(
          `${process.env.FINANCE_API_BASE_URL ?? 'http://localhost:3341'}/api/finance/v1/my-tasks?limit=${GROUP_ROWS}`,
          cookie,
        )
        : Promise.resolve(undefined),
    ]);
  // Chỉ hiện thẻ cho người có quyền duyệt hoặc ghi sổ ít nhất một loại phiếu.
  const financeTasks = financeTasksRes?.canProcess ? financeTasksRes : undefined;
  const hrmTasks = hrmTasksRes?.data ?? [];
  const hrmTasksTotal = hrmTasksRes?.total ?? hrmTasks.length;
  const stocks = warehouses
    ? await Promise.all(
      warehouses.map((warehouse) =>
        read<MaterialInventory[]>(
          `${inventoryApi}/api/inventory/v1/warehouses/${encodeURIComponent(warehouse.code)}/stock`,
          cookie,
        ),
      ),
    )
    : undefined;
  const availableByMaterial = new Map<string, number>();
  for (const stock of stocks ?? [])
    for (const item of stock ?? [])
      availableByMaterial.set(
        item.materialId,
        (availableByMaterial.get(item.materialId) ?? 0) + item.available,
      );
  const lowStock =
    materials?.filter(
      (item) =>
        item.isActive &&
        item.minStock > 0 &&
        (availableByMaterial.get(item.id) ?? 0) < item.minStock,
    ) ?? [];
  // Tới lượt bạn thao tác: câu tóm tắt "chờ bạn thao tác" giữ đúng nghĩa này.
  const actionable = (procedure?.instances ?? []).filter(
    (item) =>
      item.status === 'running' &&
      item.authorization?.availableActions?.some(
        (action) => action !== 'comment',
      ),
  );
  // "Hồ sơ cần bạn xử lý": mọi hồ sơ ở bước bạn cùng làm (vai R, E, C, A, đầu việc) tới khi bước xong, kể cả khi bạn
  // đã xong phần mình và đang chờ người cùng bước. Tới lượt bạn lên trước. Chỉ để hiển thị; thao tác vẫn theo quyền.
  const procedureDesk = (procedure?.instances ?? [])
    .map((item, index) => ({
      item,
      index,
      part: actionable.includes(item)
        ? ('act' as const)
        : item.status === 'running'
          ? item.authorization?.currentStepPart
          : undefined,
    }))
    .filter((row): row is typeof row & { part: 'act' | 'upcoming' | 'done' } => Boolean(row.part))
    .sort((left, right) => DESK_PART_ORDER[left.part] - DESK_PART_ORDER[right.part] || left.index - right.index);
  // Công việc của tôi bên Workspace: việc dự án đang mở được giao cho tôi, cộng "Công việc khác" tôi làm
  // hoặc đang chờ tôi duyệt. Quá hạn lên đầu.
  const bucketRank = (bucket: string) => {
    const index = BUCKET_ORDER.indexOf(bucket);
    return index < 0 ? BUCKET_ORDER.length : index;
  };
  const workToDo = [
    ...(workspace?.items ?? []).map((entry) => ({
      key: `item-${entry.item.id}`,
      code: entry.item.code,
      title: entry.item.title,
      projectKey: entry.item.projectId,
      projectCode: entry.projectCode,
      projectName: entry.projectName,
      projectHref: `/modules/workspace?project=${encodeURIComponent(entry.item.projectId)}&${RETURN_HOME}`,
      priority: entry.item.priority,
      status: entry.item.status,
      bucket: entry.bucket,
      href: `/modules/workspace?project=${encodeURIComponent(entry.item.projectId)}&${RETURN_HOME}#projects/work-item/${encodeURIComponent(entry.item.id)}`,
    })),
    ...(workspace?.standaloneTasks ?? []).map((entry) => ({
      key: `task-${entry.task.id}`,
      code: entry.task.code,
      title: entry.task.title,
      projectKey: 'standalone',
      projectCode: '',
      projectName: 'Công việc khác (không thuộc dự án)',
      projectHref: `/modules/workspace?${RETURN_HOME}#my-work`,
      priority: entry.task.priority,
      status: entry.awaitingMyApproval ? 'review' : entry.task.status,
      bucket: entry.bucket,
      href: `/modules/workspace?${RETURN_HOME}#tasks/${encodeURIComponent(entry.task.id)}`,
    })),
  ].sort((left, right) => bucketRank(left.bucket) - bucketRank(right.bucket));
  // Gom theo dự án: dự án có việc gấp nhất (quá hạn) lên đầu; trong dự án giữ thứ tự gấp trước. Việc lẻ không thuộc dự án
  // nào nằm cuối.
  const workGroups = (() => {
    const groups = new Map<string, { key: string; code: string; name: string; href: string; rows: typeof workToDo }>();
    for (const work of workToDo) {
      const group = groups.get(work.projectKey) ?? {
        key: work.projectKey,
        code: work.projectCode,
        name: work.projectName,
        href: work.projectHref,
        rows: [],
      };
      group.rows.push(work);
      groups.set(work.projectKey, group);
    }
    return [...groups.values()].sort(
      (left, right) =>
        Number(left.key === 'standalone') - Number(right.key === 'standalone') ||
        bucketRank(left.rows[0]?.bucket ?? '') - bucketRank(right.rows[0]?.bucket ?? '') ||
        left.name.localeCompare(right.name, 'vi'),
    );
  })();
  // Mỗi dự án là một nhóm gập lại sẵn (chỉ thấy tên dự án và số việc); mở ra mới thấy các việc.
  const visibleWorkGroups = workGroups;
  // Lịch chung và cuộc họp dự án còn lại trong ngày.
  const todayEvents = [
    ...(calendar?.items ?? []).map((item) => ({
      ...item,
      place: item.roomName ?? undefined,
      // Lịch riêng tư của người khác chỉ có khung giờ, không mở được chi tiết.
      href: item.refId
        ? `/calendar?event=${item.refId}${item.occurrenceStart ? `&at=${encodeURIComponent(item.occurrenceStart)}` : ''}`
        : '/calendar',
    })),
    ...(workspace?.todayEvents ?? []).map((event) => ({
      ...event,
      key: `${event.eventId}@${event.startAt}`,
      place: event.location,
      href: event.projectId
        ? `/modules/workspace?project=${event.projectId}&occurrence=${encodeURIComponent(event.startAt)}#projects/calendar/${event.eventId}`
        : '/modules/workspace#my-work',
    })),
  ]
    .filter((event) => Date.parse(event.endAt) > now.getTime())
    .sort((left, right) => Date.parse(left.startAt) - Date.parse(right.startAt));
  // Hạn gần nhất lên đầu, không có hạn xuống cuối.
  const myLetters = [...(letters?.items ?? [])].sort((left, right) => (left.dueOn ?? '9').localeCompare(right.dueOn ?? '9'));
  // Trang chủ là việc CỦA BẠN: chỉ sự cố được giao cho mình hoặc do mình ghi nhận. Không hiện sự cố của người khác;
  // xem toàn bộ thì vào module Bảo trì.
  const sameUser = (left: string | undefined, right: string) => left?.toLowerCase() === right.toLowerCase();
  const incidents = (maintenance?.occurrences ?? []).filter(
    (item) =>
      item.kind === 'incident' &&
      item.status !== 'completed' &&
      (sameUser(item.assigneeId, principal.userId) || sameUser(item.createdBy, principal.userId)),
  );
  const runningInstances = (procedure?.instances ?? []).filter(
    (item) => item.status === 'running',
  );
  const procedureStages = [
    ['S', 'Khởi tạo', '#1e3a8a'],
    ['R', 'Xem xét', '#2563eb'],
    ['E', 'Thực hiện', '#60a5fa'],
    ['C', 'Kiểm soát', '#93c5fd'],
    ['A', 'Phê duyệt', '#c7d2fe'],
  ].map(([stage, label, color]) => ({
    label,
    color,
    value: runningInstances.filter((instance) => {
      const currentStep = instance.steps?.find(
        (step) => step.id === instance.currentStepId,
      );
      return currentStep?.currentRoleStage === stage;
    }).length,
  }));
  const stockHealth = materials
    ? [
      { label: 'Cần bổ sung', color: '#ef4444', value: lowStock.length },
      {
        label: 'đủ tồn',
        color: '#10b981',
        value: materials.filter(
          (item) =>
            item.isActive &&
            item.minStock > 0 &&
            (availableByMaterial.get(item.id) ?? 0) >= item.minStock,
        ).length,
      },
      {
        label: 'chưa đặt ngưỡng',
        color: '#d1d5db',
        value: materials.filter((item) => item.isActive && item.minStock <= 0)
          .length,
      },
    ]
    : undefined;
  const nextRound = (maintenance?.occurrences ?? [])
    .filter((item) => item.kind !== 'incident' && item.status !== 'completed')
    .map((item) => new Date(item.dueAt))
    .filter((date) => !Number.isNaN(date.getTime()))
    .sort((a, b) => a.getTime() - b.getTime())[0];
  const heroSettings = heroPrefs?.effective ?? HOME_HERO_DEFAULTS;
  const displayName = principal.displayName || 'Quản trị viên';

  const workClauses: ReactNode[] = [
    ...(todayEvents.length > 0 ? [<><HomeHeroStrong>{todayEvents.length} lịch</HomeHeroStrong></>] : []),
    ...(procedure
      ? [<><HomeHeroStrong>{actionable.length} hồ sơ</HomeHeroStrong> quy trình chờ bạn thao tác</>]
      : []),
    ...(hrmTasksTotal > 0
      ? [<><HomeHeroStrong>{hrmTasksTotal} đơn từ</HomeHeroStrong> Nhân sự chờ bạn duyệt</>]
      : []),
    ...(financeTasks && financeTasks.total > 0
      ? [<><HomeHeroStrong>{financeTasks.total} phiếu tài chính</HomeHeroStrong> chờ bạn xử lý</>]
      : []),
    ...(myLetters.length > 0
      ? [<><HomeHeroStrong>{myLetters.length} công văn</HomeHeroStrong> chờ bạn xử lý</>]
      : []),
    ...(workspace
      ? [<><HomeHeroStrong>{workToDo.length} công việc</HomeHeroStrong> cần xử lý</>]
      : []),
    ...(maintenance
      ? [<><HomeHeroStrong>{incidents.length} sự cố</HomeHeroStrong> bảo trì của bạn đang mở</>]
      : []),
  ];

  const ops: {
    key: string;
    name: string;
    abbr: string;
    slot: 'dashboard.ops.procedure' | 'dashboard.ops.maintenance' | 'dashboard.ops.inventory';
    tint: string;
    href: string;
    facts: { value: string | number; label: string }[];
    bar?: { value: number; color: string }[];
    caption?: string;
  }[] = [
    ...(procedure
      ? [{
        key: 'procedure',
        slot: 'dashboard.ops.procedure' as const,
        name: 'Quy trình',
        abbr: 'PE',
        tint: 'bg-violet-100 text-violet-700',
        href: '/modules/procedure',
        facts: [
          {
            value: (procedure.definitions ?? []).filter((item) => item.status === 'published').length,
            label: 'quy trình đã công bố',
          },
          { value: runningInstances.length, label: 'hồ sơ đang chạy' },
        ],
        bar: procedureStages,
        caption: procedureStages.some((stage) => stage.value > 0)
          ? `Đang ở bước: ${procedureStages
            .filter((stage) => stage.value > 0)
            .map((stage) => `${stage.label} ${stage.value}`)
            .join(' · ')}`
          : 'Chưa có hồ sơ nào đang chạy',
      }]
      : []),
    ...(maintenance
      ? [{
        key: 'maintenance',
        slot: 'dashboard.ops.maintenance' as const,
        name: 'Bảo trì',
        abbr: 'MT',
        tint: 'bg-amber-100 text-amber-700',
        href: '/modules/maintenance',
        facts: [
          { value: maintenance.metrics?.activeSchedules ?? '—', label: 'lịch đang chạy' },
          { value: maintenance.metrics?.upcomingOccurrences ?? '—', label: 'sắp đến hạn' },
        ],
        caption: nextRound ? `Đợt gần nhất: ${VN_DATE.format(nextRound)}` : undefined,
      }]
      : []),
    ...(materials && stockHealth
      ? [{
        key: 'inventory',
        slot: 'dashboard.ops.inventory' as const,
        name: 'Kho vật tư',
        abbr: 'IV',
        tint: 'bg-blue-100 text-blue-800',
        href: '/modules/inventory',
        facts: [
          { value: warehouses?.filter((item) => item.isActive).length ?? '—', label: 'kho hoạt động' },
          { value: materials.filter((item) => item.isActive).length, label: 'mã vật tư' },
        ],
        bar: stockHealth,
        caption: stockHealth
          .slice(1)
          .map((item) => `${item.value} ${item.label}`)
          .join(' · '),
      }]
      : []),
  ];

  return (
    <div className="flex flex-col gap-4 text-[14px] text-[#18181b]">
      <RefreshOnFocus />
      <SystemAnnouncementDialog />

      <HomeHeroBanner
        settings={heroSettings}
        tenantLabel={principal.tenantSlug}
        displayName={displayName}
        // Ảnh đại diện người dùng tự tải lên ở "Tài khoản của tôi"; chưa có ảnh thì hiện chữ viết tắt.
        avatar={<UserAvatar userId={principal.userId} name={displayName} size={84} className="relative ring-2 ring-white/40 !bg-[linear-gradient(135deg,#1e90ff,#0b4785)] !text-white" />}
        summary={workClauses.length > 0 ? <>Hôm nay có {joinClauses(workClauses)}.</> : <>Hôm nay bạn chưa có việc nào cần xử lý.</>}
        actions={
          manager ? (
            <>
              <HomeHeroButton href="/users" icon={<UsersQuickIcon />}>
                Quản lý người dùng
              </HomeHeroButton>
              <HomeHeroButton href="/organization" icon={<OrganizationQuickIcon />}>
                Thiết lập tổ chức
              </HomeHeroButton>
              <HomeHeroButton href="/applications" icon={<ApplicationsQuickIcon />}>
                Quản lý ứng dụng
              </HomeHeroButton>
            </>
          ) : null
        }
      />

      {/* Cảnh báo hạn mức: chỉ quản trị công ty; tự tải sau khi trang hiện, không làm chậm trang chủ. */}
      {manager ? <PlanLimitBanner /> : null}

      {calendar || workspace ? (
        <CollapsibleGroup
          title="Lịch hôm nay"
          count={todayEvents.length}
          tone="bg-sky-100 text-sky-700"
          icon={<CalendarCardIcon />}
        >
          {todayEvents.length > 0 ? (
            <GroupTable columns="22px 190px minmax(220px,1fr) 220px" headings={['GIỜ', 'NỘI DUNG', 'ĐỊA ĐIỂM']}>
              {todayEvents.map((event) => (
                <GroupRow key={event.key} columns="22px 190px minmax(220px,1fr) 220px" href={event.href}>
                  <Dot className="bg-sky-400 shadow-[0_0_0_4px_rgba(56,189,248,.12)]" />
                  <Cell muted>
                    {event.allDay ? 'Cả ngày' : eventTime(event.startAt, event.endAt)}
                  </Cell>
                  <Cell strong title={event.title}>{event.title}</Cell>
                  <Cell small title={event.place}>{event.place ?? '—'}</Cell>
                </GroupRow>
              ))}
            </GroupTable>
          ) : (
            <Empty>Hôm nay bạn không có lịch.</Empty>
          )}
        </CollapsibleGroup>
      ) : null}

      {has('hrm') ? (
        <CollapsibleGroup
          title="Đơn từ cần bạn duyệt"
          count={hrmTasksTotal}
          tone="bg-emerald-100 text-emerald-700"
          icon={<ApprovalsCardIcon />}
        >
          {hrmTasks.length > 0 ? (
            <GroupTable
              columns="22px minmax(220px,1.2fr) minmax(160px,1fr) 110px 100px"
              headings={['TIÊU ĐỀ ĐƠN', 'NGƯỜI NỘP', 'NGÀY NỘP', 'TRẠNG THÁI']}
              footer={
                <a href="/modules/hrm/approvals" className="font-semibold text-blue-700 hover:text-blue-800">
                  {hrmTasksTotal > hrmTasks.length
                    ? `Xem đủ ${hrmTasksTotal} đơn trong Nhân sự`
                    : 'Mở Đơn từ cần xử lý trong Nhân sự'}
                </a>
              }
            >
              {hrmTasks.map((task) => (
                <GroupRow
                  key={task.taskId}
                  columns="22px minmax(220px,1.2fr) minmax(160px,1fr) 110px 100px"
                  href={`/modules/hrm/approvals?request=${encodeURIComponent(task.entityId)}`}
                >
                  <Dot
                    className={
                      task.priority === 'URGENT'
                        ? 'bg-red-500 shadow-[0_0_0_4px_rgba(239,68,68,.12)]'
                        : task.priority === 'HIGH'
                          ? 'bg-amber-500 shadow-[0_0_0_4px_rgba(245,158,11,.12)]'
                          : 'bg-emerald-500'
                    }
                  />
                  <Cell strong title={task.title}>{task.title}</Cell>
                  <Cell small title={task.requester?.fullName}>
                    {task.requester?.fullName ?? '—'}
                    {task.createdOnBehalf ? ' (tạo hộ)' : ''}
                  </Cell>
                  <Cell muted>{formatTaskDate(task.createdAt)}</Cell>
                  <span>
                    <Pill className="bg-emerald-50 text-emerald-700">Chờ duyệt</Pill>
                  </span>
                </GroupRow>
              ))}
            </GroupTable>
          ) : (
            <Empty>Không có đơn từ nào chờ bạn duyệt.</Empty>
          )}
        </CollapsibleGroup>
      ) : null}

      {procedure ? (
        <CollapsibleGroup
          title="Hồ sơ cần bạn xử lý"
          count={procedureDesk.length}
          tone="bg-violet-100 text-violet-700"
          icon={<ProcedureTasksCardIcon />}
        >
          {procedureDesk.length > 0 ? (
            <GroupTable
              columns="22px minmax(220px,1fr) 170px 150px 190px 100px"
              headings={['HỒ SƠ', 'MÃ HỒ SƠ', 'QUY TRÌNH', 'BƯỚC HIỆN TẠI', 'TRẠNG THÁI']}
              footer={
                procedureDesk.length > GROUP_ROWS ? (
                  <a href="/modules/procedure#workspace" className="font-semibold text-blue-700 hover:text-blue-800">
                    Xem đủ {procedureDesk.length} hồ sơ trong Quy trình
                  </a>
                ) : undefined
              }
            >
              {procedureDesk.slice(0, GROUP_ROWS).map(({ item, part }) => {
                const currentStep = item.steps?.find((step) => step.id === item.currentStepId);
                const note = procedureDeskNote(item, part);
                return (
                  <GroupRow
                    key={item.id}
                    columns="22px minmax(220px,1fr) 170px 150px 190px 100px"
                    href={`/modules/procedure?${RETURN_HOME}#workspace/${encodeURIComponent(item.id)}`}
                  >
                    <Dot
                      className={
                        part === 'act'
                          ? 'bg-amber-500 shadow-[0_0_0_4px_rgba(245,158,11,.12)]'
                          : 'bg-slate-400 shadow-[0_0_0_4px_rgba(148,163,184,.14)]'
                      }
                    />
                    {/* Chưa tới lượt / đã xong phần mình: ghi rõ đang chờ ai ngay dưới tên hồ sơ. */}
                    <span className="min-w-0" title={note ? `${item.title}\n${note}` : item.title}>
                      <span className="block truncate font-medium">{item.title}</span>
                      {note ? <span className="block truncate text-[12px] text-slate-500">{note}</span> : null}
                    </span>
                    <Cell muted title={item.code}>{item.code}</Cell>
                    <Cell small>
                      {item.definitionName ? (
                        <span className="rounded-md bg-violet-50 px-2 py-0.5 text-violet-800">
                          {item.definitionName}
                        </span>
                      ) : '—'}
                    </Cell>
                    <Cell small title={currentStep?.name}>{currentStep?.name ?? '—'}</Cell>
                    <span>
                      {part === 'act' ? (
                        <Pill className="bg-[#fff6d6] text-[#8a6400]">Cần xử lý</Pill>
                      ) : part === 'upcoming' ? (
                        <Pill className="bg-sky-50 text-sky-800">Sắp tới lượt</Pill>
                      ) : (
                        <Pill className="bg-slate-100 text-slate-700">Đã xử lý</Pill>
                      )}
                    </span>
                  </GroupRow>
                );
              })}
            </GroupTable>
          ) : (
            <Empty>Không có hồ sơ nào chờ bạn thao tác.</Empty>
          )}
        </CollapsibleGroup>
      ) : null}

      {financeTasks ? (
        <CollapsibleGroup
          title="Phiếu tài chính cần bạn xử lý"
          count={financeTasks.total}
          tone="bg-teal-100 text-teal-700"
          icon={<FinanceTasksCardIcon />}
        >
          {financeTasks.items.length > 0 ? (
            <GroupTable
              columns="22px minmax(220px,1.2fr) 150px 130px 100px 110px"
              headings={['PHIẾU', 'NGƯỜI LẬP', 'SỐ TIỀN', 'NGÀY', 'VIỆC CẦN LÀM']}
              footer={
                financeTasks.total > financeTasks.items.length ? (
                  <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
                    <a
                      href={financeTasks.groups[0]?.path ?? '/modules/finance'}
                      className="font-semibold text-blue-700 hover:text-blue-800"
                    >
                      Xem đủ {financeTasks.total} phiếu trong Tài chính
                    </a>
                    {/* Nhiều loại phiếu hoặc việc khác nhau: mỗi nhóm mở đúng danh sách đã lọc. */}
                    {financeTasks.groups.length > 1
                      ? financeTasks.groups.map((group) => (
                        <a
                          key={`${group.kind}-${group.task}`}
                          href={group.path}
                          className="text-[13px] text-slate-600 hover:text-blue-800"
                        >
                          {FINANCE_KIND_LABEL[group.kind]} {FINANCE_TASK_LABEL[group.task].toLowerCase()} ({group.total})
                        </a>
                      ))
                      : null}
                  </span>
                ) : undefined
              }
            >
              {financeTasks.items.map((voucher) => (
                <GroupRow
                  key={voucher.id}
                  columns="22px minmax(220px,1.2fr) 150px 130px 100px 110px"
                  href={voucher.path}
                >
                  <Dot className="bg-amber-500 shadow-[0_0_0_4px_rgba(245,158,11,.12)]" />
                  <span className="min-w-0" title={`${voucher.title}\n${FINANCE_KIND_LABEL[voucher.kind]} ${voucher.code}`}>
                    <span className="block truncate font-medium">{voucher.title}</span>
                    <span className="block truncate text-[12px] text-slate-500">
                      {FINANCE_KIND_LABEL[voucher.kind]} · {voucher.code}
                    </span>
                  </span>
                  <Cell small title={voucher.createdByName ?? undefined}>{voucher.createdByName ?? '—'}</Cell>
                  <Cell muted>{voucher.amount === null ? '—' : VN_MONEY.format(voucher.amount)}</Cell>
                  <Cell muted>{formatTaskDate(voucher.voucherDate)}</Cell>
                  <span>
                    <Pill className="bg-[#fff6d6] text-[#8a6400]">{FINANCE_TASK_LABEL[voucher.task]}</Pill>
                  </span>
                </GroupRow>
              ))}
            </GroupTable>
          ) : (
            <Empty>Không có phiếu tài chính nào chờ bạn xử lý.</Empty>
          )}
        </CollapsibleGroup>
      ) : null}

      {letters ? (
        <CollapsibleGroup
          title="Công văn chờ bạn xử lý"
          count={myLetters.length}
          tone="bg-blue-100 text-blue-800"
          icon={<CorrespondenceCardIcon />}
        >
          {myLetters.length > 0 ? (
            <GroupTable
              columns="22px minmax(220px,1fr) 130px 190px 110px 150px"
              headings={['TRÍCH YẾU', 'SỐ', 'NƠI GỬI', 'HẠN', 'BƯỚC']}
              footer={
                myLetters.length > GROUP_ROWS ? (
                  <a href="/modules/correspondence#mine" className="font-semibold text-blue-700 hover:text-blue-800">
                    Xem đủ {myLetters.length} công văn
                  </a>
                ) : undefined
              }
            >
              {myLetters.slice(0, GROUP_ROWS).map((letter) => (
                <GroupRow
                  key={letter.id}
                  columns="22px minmax(220px,1fr) 130px 190px 110px 150px"
                  href={`/modules/correspondence#letters/${encodeURIComponent(letter.id)}`}
                >
                  <Dot className="bg-amber-500 shadow-[0_0_0_4px_rgba(245,158,11,.12)]" />
                  <Cell strong title={letter.subject}>{letter.subject}</Cell>
                  <Cell muted title={letter.displayNo}>{letter.displayNo}</Cell>
                  <Cell small title={letter.senderOrg}>{letter.senderOrg}</Cell>
                  <Cell small>
                    <span className={letter.dueOn && letter.dueOn < today ? 'font-semibold text-red-600' : undefined}>
                      {formatTaskDate(letter.dueOn)}
                    </span>
                  </Cell>
                  <Cell small title={letter.stageLabel}>{letter.stageLabel}</Cell>
                </GroupRow>
              ))}
            </GroupTable>
          ) : (
            <Empty>Không có công văn nào chờ bạn xử lý.</Empty>
          )}
        </CollapsibleGroup>
      ) : null}

      {workspace ? (
        <CollapsibleGroup
          title="Công việc cần xử lý"
          count={workToDo.length}
          tone="bg-amber-100 text-amber-800"
          icon={<WorkTodoCardIcon />}
        >
          {workToDo.length > 0 ? (
            <GroupTable
              columns="22px minmax(220px,1fr) 130px 120px 110px"
              headings={['CÔNG VIỆC', 'ƯU TIÊN', 'HẠN', 'TRẠNG THÁI']}
              footer={
                workToDo.length > 0 ? (
                  <a href="/modules/workspace#my-work" className="font-semibold text-blue-700 hover:text-blue-800">
                    Xem chi tiết
                  </a>
                ) : undefined
              }
            >
              {visibleWorkGroups.map((group) => (
                <details key={group.key} className="group/work border-t border-[#f1f3f6]">
                  <summary
                    title={group.code ? `${group.code} · ${group.name}` : group.name}
                    className="flex cursor-pointer list-none items-center gap-2 bg-[#f8fafc] px-5 py-2.5 text-[14px] text-[#18181b] hover:text-blue-700 [&::-webkit-details-marker]:hidden"
                  >
                    <ChevronRight
                      aria-hidden
                      className="size-4 shrink-0 text-slate-500 transition-transform group-open/work:rotate-90"
                    />
                    {group.code ? <span className="tabular-nums font-normal text-slate-500">{group.code}</span> : null}
                    <span className="min-w-0 flex-1 truncate font-bold">{group.name}</span>
                    <span className="whitespace-nowrap text-[13px] font-medium text-slate-500">
                      {group.rows.length} việc
                      {group.rows.some((row) => row.bucket === 'overdue') ? (
                        <span className="ml-2 font-semibold text-red-600">
                          · Quá hạn {group.rows.filter((row) => row.bucket === 'overdue').length}
                        </span>
                      ) : null}
                    </span>
                  </summary>
                  <div>
                    {group.rows.map((work) => {
                      const priority = WORK_PRIORITY[work.priority];
                      const status = WORK_STATUS[work.status];
                      return (
                        <GroupRow key={work.key} columns="22px minmax(220px,1fr) 130px 120px 110px" href={work.href}>
                          <Dot className={priority?.dot ?? 'bg-amber-500'} />
                          <Cell strong title={work.title}>
                            {work.title}
                          </Cell>
                          <Cell small>{priority?.label ?? work.priority}</Cell>
                          <Cell small>
                            <span className={work.bucket === 'overdue' ? 'font-semibold text-red-600' : undefined}>
                              {BUCKET_LABEL[work.bucket] ?? '—'}
                            </span>
                          </Cell>
                          <span>
                            <Pill className={status?.className ?? 'bg-slate-100 text-slate-700'}>
                              {status?.label ?? work.status}
                            </Pill>
                          </span>
                        </GroupRow>
                      );
                    })}
                  </div>
                </details>
              ))}
            </GroupTable>
          ) : (
            <Empty>Không có công việc nào cần bạn xử lý.</Empty>
          )}
        </CollapsibleGroup>
      ) : null}

      {maintenance ? (
        <CollapsibleGroup
          title="Sự cố bảo trì của bạn"
          count={incidents.length}
          tone="bg-amber-100 text-amber-700"
          icon={<MaintenanceIncidentsCardIcon />}
        >
          {incidents.length > 0 ? (
            <GroupTable
              columns="22px minmax(220px,1fr) 150px 190px 120px 110px"
              headings={['SỰ CỐ', 'MÃ', 'THIẾT BỊ', 'ƯU TIÊN', 'TRẠNG THÁI']}
              footer={
                incidents.length > GROUP_ROWS ? (
                  <a href="/modules/maintenance#history" className="font-semibold text-blue-700 hover:text-blue-800">
                    Xem đủ {incidents.length} sự cố của bạn trong Bảo trì
                  </a>
                ) : undefined
              }
            >
              {incidents.slice(0, GROUP_ROWS).map((item) => {
                const priority = PRIORITY_LABELS[item.priority];
                return (
                  <GroupRow
                    key={item.id}
                    columns="22px minmax(220px,1fr) 150px 190px 120px 110px"
                    href={`/modules/maintenance#history/${encodeURIComponent(item.id)}`}
                  >
                    <Dot className={priority?.dot ?? 'bg-amber-500'} />
                    <Cell strong title={item.title}>{item.title}</Cell>
                    <Cell muted>{item.code ?? '—'}</Cell>
                    <Cell small title={item.assetName ?? item.assetCode}>
                      {item.assetName ?? item.assetCode}
                    </Cell>
                    <Cell small>{priority?.label ?? item.priority}</Cell>
                    <span>
                      <Pill className="bg-red-100 text-red-700">Sự cố mở</Pill>
                    </span>
                  </GroupRow>
                );
              })}
            </GroupTable>
          ) : (
            <Empty>Không có sự cố nào giao cho bạn hoặc do bạn ghi nhận.</Empty>
          )}
        </CollapsibleGroup>
      ) : null}

      {ops.length > 0 ? (
        <section
          aria-labelledby="ops-title"
          className="mt-2 overflow-hidden rounded-[14px] border border-[#eef0f3] bg-white"
        >
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 bg-[#fafbfc] px-5 py-3">
            <h2 id="ops-title" className="m-0 flex-1 text-[16px] font-bold">
              Tình hình vận hành
            </h2>
            <span className="rounded-md border border-[#eef0f3] bg-white px-2.5 py-0.5 text-[13px] font-medium text-slate-500">
              {VN_WEEKDAY_DATE.format(new Date())}
            </span>
          </div>
          <div className="overflow-x-auto">
            <div className="min-w-[680px]">
              {ops.map((row) => {
                const total = row.bar?.reduce((sum, item) => sum + item.value, 0) ?? 0;
                return (
                  <div
                    key={row.key}
                    className="grid grid-cols-[28px_110px_minmax(220px,1fr)_200px_84px] items-center gap-x-3.5 border-t border-[#f1f3f6] px-5 py-[11px] text-[14px]"
                  >
                    <span aria-hidden className={`grid size-7 place-items-center rounded-[7px] text-[12px] font-extrabold ${row.tint} has-[>svg[data-brand-slot]]:bg-transparent [&>svg[data-brand-slot]]:size-full [&>svg[data-brand-slot]]:rounded-[inherit]`}>
                      <OpsBadgeIcon slot={row.slot} abbr={row.abbr} />
                    </span>
                    <b className="font-semibold">{row.name}</b>
                    <span className="flex flex-wrap gap-x-4 gap-y-0.5 text-slate-600">
                      {row.facts.map((fact) => (
                        <span key={fact.label} className="flex items-center gap-1.5 whitespace-nowrap">
                          <b className="text-[#18181b] tabular-nums">{fact.value}</b>
                          {fact.label}
                        </span>
                      ))}
                    </span>
                    <span className="flex flex-col gap-1">
                      {row.bar ? (
                        <span aria-hidden className="flex h-1.5 overflow-hidden rounded-full bg-[#f1f3f6]">
                          {total > 0
                            ? row.bar.map((segment) => (
                              <span
                                key={segment.color}
                                style={{
                                  width: `${(segment.value / total) * 100}%`,
                                  background: segment.color,
                                }}
                              />
                            ))
                            : null}
                        </span>
                      ) : null}
                      {row.caption ? (
                        <span className="text-[12px] text-slate-500">{row.caption}</span>
                      ) : null}
                    </span>
                    <a
                      href={row.href}
                      className="justify-self-end text-[13px] font-semibold text-blue-700 hover:text-blue-800"
                    >
                      Mở module
                    </a>
                  </div>
                );
              })}
            </div>
          </div>
        </section>
      ) : null}
    </div>
  );
}

const TASK_DATE = new Intl.DateTimeFormat('vi-VN', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  timeZone: 'Asia/Ho_Chi_Minh',
});

function formatTaskDate(value?: string): string {
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? TASK_DATE.format(date) : '—';
}

function GroupTable({
  columns,
  headings,
  footer,
  children,
}: {
  columns: string;
  headings: string[];
  footer?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="overflow-x-auto">
      <div className="min-w-[760px] py-1">
        <div
          className="grid items-center gap-x-3 px-5 py-2 text-[12px] font-semibold tracking-[0.4px] text-slate-500"
          style={{ gridTemplateColumns: columns }}
        >
          <span />
          {headings.map((heading) => (
            <span key={heading}>{heading}</span>
          ))}
        </div>
        {children}
        {footer ? (
          <div className="border-t border-[#f1f3f6] px-5 py-2.5 text-[14px]">{footer}</div>
        ) : null}
      </div>
    </div>
  );
}

function GroupRow({
  columns,
  href,
  children,
}: {
  columns: string;
  href: string;
  children: ReactNode;
}) {
  return (
    <a
      href={href}
      className="grid items-center gap-x-3 border-t border-[#f1f3f6] px-5 py-[11px] text-[14px] text-[#18181b] hover:bg-[#f4f6f9]"
      style={{ gridTemplateColumns: columns }}
    >
      {children}
    </a>
  );
}

function Cell({
  strong = false,
  muted = false,
  small = false,
  title,
  children,
}: {
  strong?: boolean;
  muted?: boolean;
  small?: boolean;
  title?: string;
  children: ReactNode;
}) {
  return (
    <span
      title={title}
      className={`truncate ${strong ? 'font-medium' : ''} ${muted ? 'text-[13px] tabular-nums text-slate-600' : ''
        } ${small ? 'text-[13px] text-slate-700' : ''}`}
    >
      {children}
    </span>
  );
}

function Dot({ className }: { className: string }) {
  return <span aria-hidden className={`size-2.5 rounded-full ${className}`} />;
}

function Pill({ className, children }: { className: string; children: ReactNode }) {
  return (
    <span className={`whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-semibold ${className}`}>
      {children}
    </span>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="m-0 px-5 py-[18px] text-center text-[14px] text-slate-500">{children}</p>;
}
