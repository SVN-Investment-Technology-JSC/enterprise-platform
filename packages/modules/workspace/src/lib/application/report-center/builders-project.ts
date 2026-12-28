import type { ReportBlock, ReportCell, ReportDocument, ReportGanttRow, ReportRow, ReportTone } from '@enterprise-platform/contracts-workspace';
import type { RcMember, RcProject, RcWorkItem } from './report-center.port.js';
import {
  NO_CUSTOMER_LABEL,
  NO_TYPE_LABEL,
  dayText,
  documentOf,
  groupBy,
  percentOf,
  personName,
  priorityLabel,
  projectStatusLabel,
  unitName,
  workItemStatusLabel,
  type ReportContext,
} from './report-context.js';
import {
  HEALTH_LABELS,
  PROCEDURE_STATUS_LABELS,
  daysBetween,
  daysLate,
  healthOf,
  isClosed,
  isOpen,
  isOverdue,
  itemStats,
  moneyOf,
  priorityTone,
  procedureTone,
  progressTone,
  projectTone,
  workItemTone,
} from './report-metrics.js';

const ROLE_LABELS: Readonly<Record<RcMember['role'], string>> = {
  owner: 'Phụ trách',
  manager: 'Quản lý',
  member: 'Thành viên',
  viewer: 'Người xem',
};
const ROLE_ORDER: Readonly<Record<RcMember['role'], number>> = { owner: 0, manager: 1, member: 2, viewer: 3 };

/** Trần số dòng của các bảng liệt kê trong báo cáo chi tiết dự án (đọc được trên giấy). */
const LIST_LIMIT = 40;
const GANTT_LIMIT = 42;

function itemTone(item: RcWorkItem, today: string): ReportTone {
  if (item.status === 'done') return 'good';
  if (item.status === 'cancelled') return 'muted';
  if (isOverdue(item, today) || item.status === 'blocked') return 'bad';
  if (item.status === 'in_progress') return 'info';
  if (item.status === 'review') return 'warn';
  return 'muted';
}

/**
 * Hàng cho sơ đồ Gantt tóm tắt: mọi giai đoạn và mốc, cộng các việc đáng chú ý (đang làm, quá hạn, vướng mắc) dưới từng giai đoạn,
 * không quá `GANTT_LIMIT` dòng. Việc thiếu ngày kế hoạch bị bỏ.
 */
export function ganttRowsOf(items: readonly RcWorkItem[], today: string): ReportGanttRow[] {
  const dated = items.filter((item) => item.status !== 'cancelled' && (item.plannedStart ?? item.plannedEnd));
  const rowOf = (item: RcWorkItem): ReportGanttRow => {
    const start = item.plannedStart ?? item.plannedEnd ?? '';
    const end = item.plannedEnd ?? item.plannedStart ?? '';
    return {
      label: `${item.code} · ${item.title}`,
      kind: item.itemType === 'phase' ? 'phase' : item.itemType === 'milestone' ? 'milestone' : 'task',
      start: start <= end ? start : end,
      end: start <= end ? end : start,
      percent: item.status === 'done' ? 100 : item.progressPercent,
      tone: itemTone(item, today),
    };
  };
  const phases = dated.filter((item) => item.itemType === 'phase' && item.parentId === null).sort(byStart);
  const phaseIds = new Set(phases.map((phase) => phase.id));
  const childrenOf = groupBy(
    dated.filter((item) => item.itemType !== 'phase' && item.parentId !== null && phaseIds.has(item.parentId)),
    (item) => item.parentId ?? '',
  );
  const orphans = dated.filter((item) => item.itemType !== 'phase' && (item.parentId === null || !phaseIds.has(item.parentId))).sort(byStart);

  const notable = (item: RcWorkItem) => item.itemType === 'milestone' || item.status === 'in_progress' || item.status === 'blocked' || isOverdue(item, today);
  const budget = Math.max(0, GANTT_LIMIT - phases.length - orphans.filter(notable).length);
  const rows: ReportGanttRow[] = [];
  let remaining = budget;
  for (const phase of phases) {
    rows.push(rowOf(phase));
    const children = (childrenOf.get(phase.id) ?? []).sort(byStart);
    const picked = children.filter(notable).slice(0, Math.max(0, remaining));
    remaining -= picked.length;
    for (const child of picked) rows.push(rowOf(child));
  }
  for (const item of orphans.filter(notable).slice(0, GANTT_LIMIT)) rows.push(rowOf(item));
  return rows.slice(0, GANTT_LIMIT + phases.length);
}

const byStart = (a: RcWorkItem, b: RcWorkItem) => (a.plannedStart ?? a.plannedEnd ?? '').localeCompare(b.plannedStart ?? b.plannedEnd ?? '') || a.code.localeCompare(b.code);

const dayRange = (rows: readonly ReportGanttRow[], project: RcProject): { start: string; end: string } => {
  const starts = [...rows.map((row) => row.start), ...(project.startDate ? [project.startDate] : [])].filter(Boolean).sort();
  const ends = [...rows.map((row) => row.end), ...(project.endDate ? [project.endDate] : [])].filter(Boolean).sort();
  return { start: starts[0] ?? project.startDate ?? '', end: ends[ends.length - 1] ?? project.endDate ?? '' };
};

const ITEM_TYPE_LABELS: Readonly<Record<RcWorkItem['itemType'], string>> = { phase: 'Giai đoạn', task: 'Công việc', milestone: 'Mốc' };

/** Các giai đoạn phía trên một việc, từ gần tới xa. Dữ liệu cha con bị vòng thì dừng ở lần gặp lại đầu tiên. */
function phasesAbove(item: RcWorkItem, byId: ReadonlyMap<string, RcWorkItem>): RcWorkItem[] {
  const found: RcWorkItem[] = [];
  const seen = new Set([item.id]);
  for (let parent = byId.get(item.parentId ?? ''); parent && !seen.has(parent.id); parent = byId.get(parent.parentId ?? '')) {
    seen.add(parent.id);
    if (parent.itemType === 'phase') found.push(parent);
  }
  return found;
}

/**
 * Mọi giai đoạn, việc, mốc ở mọi cấp, trừ việc đã huỷ: số dòng khớp chỉ số "Công việc". Xếp theo giai đoạn gốc, việc ngoài giai
 * đoạn ở cuối. Cột `paperOptional` được lược trên PDF, Word khi không vừa trang.
 */
function workItemListBlock(ctx: ReportContext, items: readonly RcWorkItem[]): ReportBlock {
  const byId = new Map(items.map((item) => [item.id, item]));
  const entries = items
    .filter((item) => item.status !== 'cancelled')
    .map((item) => {
      const above = phasesAbove(item, byId);
      return { item, phase: above[0], root: above[above.length - 1] ?? (item.itemType === 'phase' ? item : undefined) };
    })
    .sort((a, b) => {
      if (a.root?.id !== b.root?.id) return a.root && b.root ? byStart(a.root, b.root) || a.root.id.localeCompare(b.root.id) : a.root ? -1 : 1;
      if (a.item === a.root || b.item === b.root) return a.item === a.root ? -1 : 1;
      return byStart(a.item, b.item);
    });
  const shown = entries.slice(0, ctx.itemListLimit);
  return {
    type: 'table',
    title: 'Danh sách công việc',
    note: shown.length < entries.length ? `Chỉ hiện ${shown.length} việc đầu trong ${entries.length} việc. Xuất Excel hoặc CSV để có đủ.` : undefined,
    columns: [
      { key: 'code', label: 'Mã', width: 11 },
      { key: 'title', label: 'Công việc', width: 40, wrap: true },
      { key: 'type', label: 'Loại', width: 11, paperOptional: true, paperMinWidth: 54 },
      { key: 'phase', label: 'Giai đoạn cha', width: 28, wrap: true, paperOptional: true },
      { key: 'who', label: 'Người phụ trách', width: 20 },
      { key: 'co', label: 'Người cùng làm', width: 26, wrap: true, paperOptional: true },
      { key: 'status', label: 'Trạng thái', width: 14, align: 'center' },
      { key: 'priority', label: 'Ưu tiên', width: 11, align: 'center', paperOptional: true },
      { key: 'start', label: 'Bắt đầu kế hoạch', format: 'date', width: 12 },
      { key: 'end', label: 'Kết thúc kế hoạch', format: 'date', width: 12 },
      { key: 'actualStart', label: 'Bắt đầu thực tế', format: 'date', width: 12, paperOptional: true },
      { key: 'actualEnd', label: 'Kết thúc thực tế', format: 'date', width: 12, paperOptional: true },
      { key: 'percent', label: 'Tiến độ', format: 'percent', width: 18, bar: true },
      { key: 'late', label: 'Trễ', format: 'days', width: 10 },
      { key: 'hours', label: 'Giờ ước tính', format: 'hours', width: 12, paperOptional: true },
    ],
    rows: shown.map(({ item, phase }) => ({
      code: item.code,
      title: item.title,
      type: ITEM_TYPE_LABELS[item.itemType],
      phase: phase ? `${phase.code} · ${phase.title}` : '',
      who: personName(ctx, item.assigneeUserId),
      co: item.participantIds.filter((id) => id !== item.assigneeUserId).map((id) => personName(ctx, id)).filter(Boolean).join(', '),
      status: { v: workItemStatusLabel(ctx, item.status), tone: itemTone(item, ctx.today) },
      priority: { v: priorityLabel(ctx, item.priority), tone: priorityTone(item.priority) },
      start: item.plannedStart,
      end: item.plannedEnd,
      actualStart: item.actualStart,
      actualEnd: item.actualEnd,
      percent: item.status === 'done' ? 100 : item.progressPercent,
      late: daysLate(item, ctx.today) || null,
      hours: item.estimateHours,
    })),
    emptyText: 'Dự án chưa có công việc nào.',
  };
}

/* ------------------------------------------------------------------ 4. Báo cáo chi tiết một dự án */

export function buildProjectDetail(ctx: ReportContext): ReportDocument {
  const project = ctx.data.projects[0];
  if (!project) {
    return documentOf(ctx, {
      title: 'Báo cáo chi tiết dự án',
      fileParts: ['ChiTietDuAn'],
      period: false,
      blocks: [{ type: 'text', text: 'Không tìm thấy dự án trong phạm vi bạn được xem.' }],
    });
  }
  const today = ctx.today;
  const items = ctx.data.items.filter((item) => item.projectId === project.id);
  const stats = itemStats(items, today);
  const money = ctx.moneyVisible(project.id);
  const inputs = ctx.data.finance.get(project.id);
  const voucher = ctx.data.vouchers?.byProject.get(project.id);
  const voucherKnown = ctx.data.vouchers !== undefined && ctx.data.vouchers.failure === undefined;
  const collected = voucherKnown ? (voucher?.received ?? 0) : null;
  const figures = money && inputs ? moneyOf(inputs, collected) : undefined;
  const health = healthOf({
    project,
    stats,
    today,
    ...(figures ? { forecastCost: figures.forecastCost, actualCost: figures.actualCost } : {}),
  });

  const members = ctx.data.members.filter((member) => member.projectId === project.id).sort((a, b) => ROLE_ORDER[a.role] - ROLE_ORDER[b.role]);
  const owner = members.find((member) => member.role === 'owner')?.userId ?? project.ownerUserId;
  const managers = members.filter((member) => member.role === 'manager').map((member) => personName(ctx, member.userId)).filter(Boolean);
  const contracts = ctx.data.contracts.filter((contract) => contract.projectId === project.id);
  const docs = ctx.data.documents.find((doc) => doc.projectId === project.id);
  const totalDays = project.startDate && project.endDate ? daysBetween(project.startDate, project.endDate) + 1 : undefined;

  const contractText = contracts
    .map((contract) => `${contract.code}${contract.signedDate ? ` · ký ${dayText(contract.signedDate)}` : ''}${money && contract.value !== null ? ` · ${new Intl.NumberFormat('vi-VN').format(contract.value)} đ` : ''}`)
    .join('; ');

  const blocks: ReportBlock[] = [];

  /* Chỉ số chính */
  const kpis: Extract<ReportBlock, { type: 'kpis' }>['items'][number][] = [
    {
      label: 'Tiến độ tổng',
      value: project.status === 'completed' ? 100 : project.progressPercent,
      format: 'percent',
      tone: progressTone(health.variance),
      hint: health.planned === undefined ? 'Chưa đủ ngày để so với kế hoạch' : `Kế hoạch theo thời gian: ${health.planned}%`,
    },
    { label: 'Sức khoẻ dự án', value: health.label, tone: health.state === 'muted' ? 'muted' : health.state, hint: health.reasons[0] },
    { label: 'Công việc', value: stats.total - stats.cancelled, format: 'number', hint: `${stats.done} xong · ${stats.inProgress} đang làm` },
    { label: 'Quá hạn', value: stats.overdue, format: 'number', tone: stats.overdue > 0 ? 'bad' : 'good', hint: stats.blocked > 0 ? `${stats.blocked} việc vướng mắc` : undefined },
  ];
  if (figures) {
    kpis.push(
      { label: 'Giá trị hợp đồng', value: figures.contractValue, format: 'money' },
      { label: 'Đã thu', value: figures.collected, format: 'money', tone: 'good', hint: figures.collected === null ? 'Chưa đọc được từ module Tài chính' : percentHint(figures.collected, figures.contractValue) },
      { label: 'Còn phải thu', value: figures.receivable, format: 'money', tone: figures.receivable ? 'warn' : 'default' },
      { label: 'Chi phí thực tế', value: figures.actualCost, format: 'money', hint: figures.budget ? `${percentOf(figures.actualCost, figures.budget)}% ngân sách` : undefined },
      { label: 'Lãi gộp ước tính', value: figures.profit, format: 'money', tone: figures.profit !== null && figures.profit < 0 ? 'bad' : 'good', hint: figures.margin === null ? undefined : `Biên ${figures.margin}%` },
    );
  }
  kpis.push({ label: 'Tài liệu', value: docs?.count ?? 0, format: 'number', hint: docs?.latestAt ? `Cập nhật ${dayText(docs.latestAt.slice(0, 10))}` : undefined });
  blocks.push({ type: 'kpis', title: 'Chỉ số chính', items: kpis });

  /* Trang bìa: thông tin chung */
  blocks.push({
    type: 'facts',
    title: 'Thông tin chung',
    items: [
      { label: 'Mã dự án', value: project.code },
      { label: 'Trạng thái', value: projectStatusLabel(ctx, project.status) },
      { label: 'Khách hàng', value: project.customerName ?? NO_CUSTOMER_LABEL },
      { label: 'Phân loại', value: project.projectType || NO_TYPE_LABEL },
      { label: 'Người phụ trách', value: personName(ctx, owner) || '—' },
      { label: 'Quản lý dự án', value: managers.join(', ') || '—' },
      { label: 'Phòng ban', value: unitName(ctx, project.orgUnitId) || '—' },
      { label: 'Hợp đồng', value: contractText || '—' },
      { label: 'Ngày bắt đầu', value: project.startDate ? dayText(project.startDate) : '—' },
      { label: 'Ngày kết thúc (kế hoạch)', value: project.endDate ? dayText(project.endDate) : '—' },
      { label: 'Thời gian thực hiện', value: totalDays ? `${totalDays} ngày` : '—' },
      { label: 'Số thành viên', value: String(members.length) },
      ...(project.description ? [{ label: 'Mô tả', value: project.description }] : []),
    ],
  });

  /* Tiến độ theo giai đoạn */
  const phases = items.filter((item) => item.itemType === 'phase' && item.parentId === null && item.status !== 'cancelled').sort(byStart);
  if (phases.length > 0) {
    const phaseRows: ReportRow[] = phases.map((phase) => {
      const descendants = items.filter((item) => item.parentId === phase.id && item.status !== 'cancelled');
      const s = itemStats(descendants, today);
      return {
        name: `${phase.code} · ${phase.title}`,
        status: { v: workItemStatusLabel(ctx, phase.status), tone: workItemTone(phase.status) },
        percent: phase.status === 'done' ? 100 : phase.progressPercent,
        total: descendants.length,
        done: s.done,
        overdue: s.overdue > 0 ? { v: s.overdue, tone: 'bad' as const } : 0,
        start: phase.plannedStart,
        end: phase.plannedEnd,
      };
    });
    blocks.push({
      type: 'chart',
      title: 'Tiến độ theo giai đoạn',
      kind: 'hbar',
      format: 'percent',
      labels: phases.map((phase) => phase.title),
      series: [{ name: 'Hoàn thành', values: phases.map((phase) => (phase.status === 'done' ? 100 : phase.progressPercent)), pointTones: phases.map((phase) => (phase.status === 'done' ? 'good' : itemTone(phase, today) === 'bad' ? 'bad' : 'info')) }],
    });
    blocks.push({
      type: 'table',
      title: 'Chi tiết giai đoạn',
      columns: [
        { key: 'name', label: 'Giai đoạn', width: 38, wrap: true },
        { key: 'status', label: 'Trạng thái', width: 14, align: 'center' },
        { key: 'percent', label: 'Tiến độ', format: 'percent', width: 18, bar: true },
        { key: 'total', label: 'Số việc', format: 'number', width: 9 },
        { key: 'done', label: 'Đã xong', format: 'number', width: 9 },
        { key: 'overdue', label: 'Quá hạn', format: 'number', width: 9 },
        { key: 'start', label: 'Bắt đầu', format: 'date', width: 12 },
        { key: 'end', label: 'Kết thúc', format: 'date', width: 12 },
      ],
      rows: phaseRows,
    });
  }

  blocks.push(workItemListBlock(ctx, items));

  /* Gantt tóm tắt */
  const gantt = ganttRowsOf(items, today);
  if (gantt.length > 0) {
    const range = dayRange(gantt, project);
    blocks.push({ type: 'gantt', title: 'Sơ đồ Gantt tóm tắt và mốc quan trọng', start: range.start, end: range.end, today, rows: gantt });
  }

  /* Công việc theo trạng thái */
  const byStatus = groupBy(items, (item) => item.status);
  const statusKeys = [...ctx.labels.workItem.keys()].filter((key) => byStatus.has(key));
  if (statusKeys.length > 0) {
    blocks.push({
      type: 'chart',
      title: 'Công việc theo trạng thái',
      kind: 'pie',
      labels: statusKeys.map((key) => workItemStatusLabel(ctx, key)),
      series: [{ name: 'Số việc', values: statusKeys.map((key) => byStatus.get(key)?.length ?? 0), pointTones: statusKeys.map(workItemTone) }],
    });
  }

  /* Thành viên và khối lượng */
  const people = new Set<string>(members.map((member) => member.userId));
  for (const item of items) if (item.assigneeUserId) people.add(item.assigneeUserId);
  const memberRows = [...people].map((userId) => {
    const mine = items.filter((item) => item.assigneeUserId === userId);
    const s = itemStats(mine, today);
    const role = members.find((member) => member.userId === userId)?.role;
    return {
      name: personName(ctx, userId) || '(không rõ)',
      role: role ? ROLE_LABELS[role] : 'Được giao việc',
      unit: ctx.people.get(userId)?.unitNames.join(', ') ?? '',
      open: s.open,
      done: s.done,
      overdue: s.overdue > 0 ? { v: s.overdue, tone: 'bad' as const } : 0,
      hours: s.estimateHours,
      percent: s.completionPercent,
      order: role ? ROLE_ORDER[role] : 9,
    };
  });
  memberRows.sort((a, b) => a.order - b.order || Number(b.open) - Number(a.open));
  blocks.push({
    type: 'table',
    title: 'Thành viên và khối lượng công việc',
    columns: [
      { key: 'name', label: 'Thành viên', width: 26 },
      { key: 'role', label: 'Vai trò', width: 14 },
      { key: 'unit', label: 'Phòng ban', width: 22, wrap: true },
      { key: 'open', label: 'Việc mở', format: 'number', width: 9 },
      { key: 'done', label: 'Đã xong', format: 'number', width: 9 },
      { key: 'overdue', label: 'Quá hạn', format: 'number', width: 9 },
      { key: 'hours', label: 'Giờ ước tính', format: 'hours', width: 12 },
      { key: 'percent', label: '% hoàn thành', format: 'percent', width: 18, bar: true },
    ],
    rows: memberRows.map((row) => ({ name: row.name, role: row.role, unit: row.unit, open: row.open, done: row.done, overdue: row.overdue, hours: row.hours, percent: row.percent })),
    totals: {
      name: 'Tổng',
      role: '',
      unit: '',
      open: stats.open,
      done: stats.done,
      overdue: stats.overdue,
      hours: stats.estimateHours,
      percent: stats.completionPercent,
    },
  });

  /* Quá hạn và rủi ro */
  const risky = items
    .filter((item) => item.itemType !== 'phase' && isOpen(item.status) && (isOverdue(item, today) || item.status === 'blocked'))
    .sort((a, b) => daysLate(b, today) - daysLate(a, today));
  blocks.push({
    type: 'table',
    title: 'Công việc quá hạn và rủi ro',
    note: risky.length > LIST_LIMIT ? `Chỉ hiện ${LIST_LIMIT} việc đầu trong ${risky.length} việc.` : undefined,
    columns: [
      { key: 'code', label: 'Mã', width: 11 },
      { key: 'title', label: 'Công việc', width: 40, wrap: true },
      { key: 'who', label: 'Người phụ trách', width: 20 },
      { key: 'end', label: 'Hạn', format: 'date', width: 12 },
      { key: 'late', label: 'Trễ', format: 'days', width: 10 },
      { key: 'status', label: 'Trạng thái', width: 14, align: 'center' },
      { key: 'priority', label: 'Ưu tiên', width: 11, align: 'center' },
    ],
    rows: risky.slice(0, LIST_LIMIT).map((item) => ({
      code: item.code,
      title: item.title,
      who: personName(ctx, item.assigneeUserId),
      end: item.plannedEnd,
      late: daysLate(item, today) || null,
      status: { v: workItemStatusLabel(ctx, item.status), tone: itemTone(item, today) },
      priority: { v: priorityLabel(ctx, item.priority), tone: priorityTone(item.priority) },
    })),
    emptyText: 'Không có công việc quá hạn hay vướng mắc.',
  });
  if (health.reasons.length > 0) blocks.push({ type: 'text', title: 'Nhận định rủi ro', text: health.reasons.map((reason) => `• ${reason}`).join('\n') });

  /* Tài chính dự án */
  if (figures) blocks.push(...financeBlocks(figures, voucher));
  else if (!money) ctx.notices.push('Phần tài chính không hiển thị vì bạn chưa có quyền xem tài chính của dự án này.');

  /* Vật tư xuất kho cho dự án */
  blocks.push(...materialBlocks(ctx, project.id, money));

  /* Hồ sơ quy trình liên quan */
  const refs = ctx.data.procedureRefs.filter((ref) => ref.projectId === project.id);
  blocks.push({
    type: 'table',
    title: 'Hồ sơ quy trình liên quan',
    columns: [
      { key: 'code', label: 'Mã hồ sơ', width: 16 },
      { key: 'label', label: 'Nội dung', width: 48, wrap: true },
      { key: 'on', label: 'Gắn với', width: 14 },
      { key: 'status', label: 'Trạng thái', width: 16, align: 'center' },
      { key: 'at', label: 'Ngày gắn', format: 'date', width: 12 },
    ],
    rows: refs.slice(0, LIST_LIMIT).map((ref) => ({
      code: ref.code ?? '',
      label: ref.label ?? '',
      on: ref.entityType === 'project' ? 'Dự án' : 'Công việc',
      status: { v: PROCEDURE_STATUS_LABELS[(ref.status ?? '').toLowerCase()] ?? (ref.status ?? 'Chưa rõ'), tone: procedureTone(ref.status) },
      at: ref.createdAt.slice(0, 10),
    })),
    note: refs.length > LIST_LIMIT ? `Chỉ hiện ${LIST_LIMIT} hồ sơ đầu trong ${refs.length} hồ sơ.` : 'Trạng thái là bản ghi nhận gần nhất từ module Quy trình.',
    emptyText: 'Dự án chưa gắn hồ sơ quy trình nào.',
  });
  const related = ctx.data.relatedObjects.filter((entry) => entry.projectId === project.id);
  if (related.length > 0) {
    blocks.push({
      type: 'table',
      title: 'Hồ sơ liên quan ở các module khác',
      columns: [
        { key: 'kind', label: 'Loại hồ sơ', width: 22 },
        { key: 'code', label: 'Mã', width: 16 },
        { key: 'label', label: 'Nội dung', width: 46, wrap: true },
        { key: 'status', label: 'Trạng thái', width: 16, align: 'center' },
        { key: 'at', label: 'Ngày gắn', format: 'date', width: 12 },
      ],
      rows: related.slice(0, LIST_LIMIT).map((entry) => ({
        kind: [entry.moduleLabel, entry.kindLabel].filter(Boolean).join(' · ') || entry.kind,
        code: entry.code ?? '',
        label: entry.label,
        status: entry.status ? { v: entry.status, tone: 'muted' as const } : '',
        at: entry.createdAt.slice(0, 10),
      })),
    });
  }

  /* Hoạt động gần đây */
  const activity = ctx.data.activity.filter((entry) => entry.projectId === project.id).slice(0, 20);
  blocks.push({
    type: 'table',
    title: 'Hoạt động gần đây',
    columns: [
      { key: 'at', label: 'Thời điểm', format: 'datetime', width: 17 },
      { key: 'who', label: 'Người thực hiện', width: 22 },
      { key: 'item', label: 'Công việc', width: 40, wrap: true },
      { key: 'text', label: 'Nội dung', width: 40, wrap: true },
    ],
    rows: activity.map((entry) => ({
      at: entry.at,
      who: personName(ctx, entry.userId),
      item: `${entry.workItemCode} · ${entry.workItemTitle}`,
      text: activityText(ctx, entry),
    })),
    emptyText: 'Chưa có hoạt động nào được ghi nhận.',
  });

  return documentOf(ctx, {
    title: 'Báo cáo chi tiết dự án',
    subtitle: `${project.code} · ${project.name}`,
    fileParts: ['ChiTietDuAn', project.code],
    period: false,
    blocks,
  });
}

function percentHint(part: number | null, whole: number | null): string | undefined {
  return part === null || !whole ? undefined : `${percentOf(part, whole)}% giá trị hợp đồng`;
}

function activityText(ctx: ReportContext, entry: { kind: 'status' | 'progress'; text: string }): string {
  if (entry.kind === 'progress') {
    const [percent, ...rest] = entry.text.split('|');
    const note = rest.join('|').trim();
    return `Báo cáo tiến độ ${percent}%${note ? `: ${note}` : ''}`;
  }
  const [from, to] = entry.text.split('>');
  const label = (key: string | undefined) => (key ? workItemStatusLabel(ctx, key) : '');
  return from ? `Đổi trạng thái từ "${label(from)}" sang "${label(to)}"` : `Chuyển sang trạng thái "${label(to)}"`;
}

function financeBlocks(
  figures: NonNullable<ReturnType<typeof moneyOf>>,
  voucher: { received: number; paid: number; pendingReceived: number; pendingPaid: number; vouchers: readonly { kind: string; code: string; date: string; content: string; status: string; amount: number }[] } | undefined,
): ReportBlock[] {
  const blocks: ReportBlock[] = [];
  const base = figures.contractValue;
  const ratio = (value: number | null): ReportCell => (value === null || !base ? null : percentOf(value, base));
  const rows: ReportRow[] = [
    { item: 'Giá trị hợp đồng', amount: figures.contractValue, ratio: base ? 100 : null, note: '' },
    { item: 'Đã thu (phiếu thu đã ghi sổ)', amount: figures.collected, ratio: ratio(figures.collected), note: figures.collected === null ? 'Chưa đọc được từ module Tài chính' : '' },
    { item: 'Còn phải thu', amount: figures.receivable, ratio: ratio(figures.receivable), note: '' },
    ...(voucher && voucher.pendingReceived > 0 ? [{ item: 'Phiếu thu đang chờ ghi sổ', amount: voucher.pendingReceived, ratio: ratio(voucher.pendingReceived), note: 'Chưa tính vào số đã thu' }] : []),
    { item: 'Ngân sách chi phí', amount: figures.budget, ratio: ratio(figures.budget), note: figures.budget === null ? 'Chưa nhập ngân sách' : '' },
    { item: 'Chi phí đã cam kết', amount: figures.committed, ratio: ratio(figures.committed), note: '' },
    { item: 'Chi phí thực tế', amount: figures.actualCost, ratio: ratio(figures.actualCost), note: figures.budget ? `${percentOf(figures.actualCost, figures.budget)}% ngân sách` : '' },
    { item: 'Chi phí dự kiến cả dự án', amount: figures.forecastCost, ratio: ratio(figures.forecastCost), note: figures.budget !== null && figures.forecastCost > figures.budget ? { v: 'Vượt ngân sách', tone: 'bad' as const } : '' },
    {
      item: 'Lãi (lỗ) gộp ước tính',
      amount: { v: figures.profit, tone: figures.profit !== null && figures.profit < 0 ? ('bad' as const) : ('good' as const) },
      ratio: ratio(figures.profit),
      note: figures.margin === null ? '' : `Biên lãi gộp ${figures.margin}%`,
    },
  ];
  blocks.push({
    type: 'table',
    title: 'Tài chính dự án',
    note: 'Chi phí thực tế là tổng chi đã ghi nhận trên công việc của dự án (gồm phiếu chi đã duyệt từ module Tài chính). Lãi gộp ước tính = giá trị hợp đồng trừ chi phí dự kiến.',
    columns: [
      { key: 'item', label: 'Khoản mục', width: 36 },
      { key: 'amount', label: 'Số tiền (đ)', format: 'money', width: 20 },
      { key: 'ratio', label: '% giá trị hợp đồng', format: 'percent', width: 18, bar: true },
      { key: 'note', label: 'Ghi chú', width: 34, wrap: true },
    ],
    rows,
  });
  const chartValues = [figures.budget ?? 0, figures.committed, figures.actualCost, figures.forecastCost];
  if (chartValues.some((value) => value > 0)) {
    blocks.push({
      type: 'chart',
      title: 'Chi phí so với ngân sách',
      kind: 'bar',
      format: 'money',
      labels: ['Ngân sách', 'Đã cam kết', 'Thực tế', 'Dự kiến cả dự án'],
      series: [{ name: 'Số tiền (đ)', values: chartValues }],
    });
  }
  if (voucher && voucher.vouchers.length > 0) {
    const recent = [...voucher.vouchers].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 15);
    blocks.push({
      type: 'table',
      title: 'Thu chi gần đây của dự án',
      columns: [
        { key: 'date', label: 'Ngày', format: 'date', width: 12 },
        { key: 'code', label: 'Số phiếu', width: 16 },
        { key: 'kind', label: 'Loại', width: 10, align: 'center' },
        { key: 'content', label: 'Nội dung', width: 44, wrap: true },
        { key: 'status', label: 'Trạng thái', width: 14, align: 'center' },
        { key: 'amount', label: 'Số tiền (đ)', format: 'money', width: 18 },
      ],
      rows: recent.map((entry) => ({
        date: entry.date,
        code: entry.code,
        kind: { v: entry.kind === 'RECEIPT' ? 'Thu' : 'Chi', tone: entry.kind === 'RECEIPT' ? ('good' as const) : ('warn' as const) },
        content: entry.content,
        status: { v: entry.status === 'APPROVED' ? 'Đã ghi sổ' : entry.status === 'PENDING' ? 'Chờ duyệt' : entry.status, tone: entry.status === 'APPROVED' ? ('good' as const) : ('muted' as const) },
        amount: entry.amount,
      })),
      note: voucher.vouchers.length > 15 ? `Hiện 15 phiếu gần nhất trong ${voucher.vouchers.length} phiếu.` : undefined,
    });
  }
  return blocks;
}

function materialBlocks(ctx: ReportContext, projectId: string, money: boolean): ReportBlock[] {
  const reader = ctx.data.issues;
  if (!reader) return [];
  if (reader.failure) {
    ctx.notices.push(
      reader.failure === 'forbidden'
        ? 'Phần vật tư xuất kho không hiển thị vì bạn chưa có quyền xem phiếu xuất kho ở module Kho.'
        : 'Phần vật tư xuất kho không có trong báo cáo vì module Kho chưa bật hoặc chưa trả lời.',
    );
    return [];
  }
  const issues = reader.byProject.get(projectId) ?? [];
  const lines = issues.flatMap((issue) => issue.lines.map((line) => ({ ...line, issue })));
  const byMaterial = groupBy(lines, (line) => line.materialCode);
  const showAmount = money && lines.every((line) => line.amount !== null);
  const materialRows: ReportRow[] = [...byMaterial.entries()]
    .map(([code, list]) => ({
      code,
      name: list[0]?.materialName ?? '',
      unit: list[0]?.unit ?? '',
      quantity: list.reduce((sum, line) => sum + line.quantity, 0),
      docs: new Set(list.map((line) => line.issue.code)).size,
      amount: showAmount ? list.reduce((sum, line) => sum + (line.amount ?? 0), 0) : null,
    }))
    .sort((a, b) => Number(b.amount ?? 0) - Number(a.amount ?? 0) || String(a.code).localeCompare(String(b.code)));
  const totalAmount = showAmount ? lines.reduce((sum, line) => sum + (line.amount ?? 0), 0) : null;
  const blocks: ReportBlock[] = [
    {
      type: 'table',
      title: 'Vật tư đã xuất kho cho dự án',
      columns: [
        { key: 'code', label: 'Mã vật tư', width: 16 },
        { key: 'name', label: 'Tên vật tư', width: 40, wrap: true },
        { key: 'unit', label: 'ĐVT', width: 9, align: 'center' },
        { key: 'quantity', label: 'Số lượng', format: 'number', width: 12 },
        { key: 'docs', label: 'Số phiếu', format: 'number', width: 10 },
        ...(showAmount ? [{ key: 'amount', label: 'Giá trị (đ)', format: 'money' as const, width: 18 }] : []),
      ],
      rows: materialRows,
      ...(materialRows.length > 0 ? { totals: { code: 'Tổng', name: `${materialRows.length} mặt hàng`, unit: '', quantity: null, docs: issues.length, amount: totalAmount } } : {}),
      emptyText: 'Chưa có phiếu xuất kho nào cho dự án này.',
      note: money && !showAmount && lines.length > 0 ? 'Giá trị không hiển thị vì bạn chưa có quyền xem giá vốn ở module Kho.' : undefined,
    },
  ];
  if (issues.length > 0) {
    blocks.push({
      type: 'table',
      title: 'Phiếu xuất kho cho dự án',
      columns: [
        { key: 'date', label: 'Ngày', format: 'date', width: 12 },
        { key: 'code', label: 'Số phiếu', width: 18 },
        { key: 'warehouse', label: 'Kho', width: 16 },
        { key: 'status', label: 'Trạng thái', width: 14, align: 'center' },
        { key: 'lines', label: 'Số dòng', format: 'number', width: 10 },
        ...(showAmount ? [{ key: 'amount', label: 'Giá trị (đ)', format: 'money' as const, width: 18 }] : []),
      ],
      rows: [...issues]
        .sort((a, b) => b.date.localeCompare(a.date))
        .slice(0, LIST_LIMIT)
        .map((issue) => ({
          date: issue.date,
          code: issue.code,
          warehouse: issue.warehouse,
          status: { v: issue.status === 'POSTED' ? 'Đã ghi sổ' : issue.status === 'APPROVED' ? 'Đã duyệt' : issue.status === 'SUBMITTED' ? 'Chờ duyệt' : issue.status, tone: issue.status === 'POSTED' ? ('good' as const) : ('warn' as const) },
          lines: issue.lines.length,
          amount: showAmount ? issue.lines.reduce((sum, line) => sum + (line.amount ?? 0), 0) : null,
        })),
    });
  }
  return blocks;
}

export const PROJECT_HEALTH_LABELS = HEALTH_LABELS;
export { projectTone, isClosed };
