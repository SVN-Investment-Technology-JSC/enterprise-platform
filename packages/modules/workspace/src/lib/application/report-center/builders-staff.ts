import type { ReportBlock, ReportCell, ReportDocument, ReportRow } from '@enterprise-platform/contracts-workspace';
import type { RcStandaloneTask, RcWorkItem } from './report-center.port.js';
import {
  dayText,
  documentOf,
  groupBy,
  percentOf,
  personName,
  priorityLabel,
  workItemStatusLabel,
  type ReportContext,
} from './report-context.js';
import {
  addDays,
  dayNumber,
  daysBetween,
  daysLate,
  isClosed,
  isDueSoon,
  isOpen,
  isOverdue,
  itemStats,
  priorityTone,
  WEEK_BUCKETS,
  WEEK_BUCKET_LABELS,
  weekBucketOf,
  workItemTone,
  type WeekBucket,
} from './report-metrics.js';

/** Việc của tôi ở dạng chung cho cả việc trong dự án lẫn việc giao lẻ. */
interface MyItem {
  readonly projectCode: string;
  readonly projectName: string;
  readonly projectId: string;
  readonly code: string;
  readonly title: string;
  readonly itemType: string;
  readonly status: string;
  readonly priority: string;
  readonly plannedStart: string | null;
  readonly plannedEnd: string | null;
  readonly percent: number;
  readonly hours: number | null;
}

export const STANDALONE_LABEL = 'Ngoài dự án';

function myItems(ctx: ReportContext): MyItem[] {
  const projects = new Map(ctx.data.projects.map((project) => [project.id, project]));
  const fromProjects = ctx.data.items.map(
    (item: RcWorkItem): MyItem => ({
      projectId: item.projectId,
      projectCode: projects.get(item.projectId)?.code ?? '',
      projectName: projects.get(item.projectId)?.name ?? '',
      code: item.code,
      title: item.title,
      itemType: item.itemType,
      status: item.status,
      priority: item.priority,
      plannedStart: item.plannedStart,
      plannedEnd: item.plannedEnd,
      percent: item.status === 'done' ? 100 : item.progressPercent,
      hours: item.estimateHours,
    }),
  );
  const standalone = ctx.data.standalone.map(
    (task: RcStandaloneTask): MyItem => ({
      projectId: '',
      projectCode: STANDALONE_LABEL,
      projectName: 'Việc giao lẻ, không thuộc dự án nào',
      code: task.code,
      title: task.title,
      itemType: 'task',
      status: task.status,
      priority: task.priority,
      plannedStart: task.plannedStart,
      plannedEnd: task.dueDate,
      percent: task.status === 'done' ? 100 : task.progressPercent,
      hours: null,
    }),
  );
  return [...fromProjects, ...standalone];
}

function timingCell(item: MyItem, today: string): ReportCell {
  if (item.status === 'done') return { v: 'Đã xong', tone: 'good' };
  if (item.status === 'cancelled') return { v: 'Đã huỷ', tone: 'muted' };
  if (!item.plannedEnd) return { v: 'Chưa có hạn', tone: 'muted' };
  const late = daysLate({ status: item.status, plannedEnd: item.plannedEnd }, today);
  if (late > 0) return { v: `Trễ ${late} ngày`, tone: 'bad' };
  const left = daysBetween(today, item.plannedEnd);
  if (left === 0) return { v: 'Đến hạn hôm nay', tone: 'warn' };
  return { v: `Còn ${left} ngày`, tone: left <= 3 ? 'warn' : 'default' };
}

const asItem = (item: MyItem) => ({ status: item.status, plannedEnd: item.plannedEnd });

/* ------------------------------------------------------------------ 1. Công việc của tôi */

export function buildMyTasks(ctx: ReportContext): ReportDocument {
  const all = myItems(ctx);
  const wantedStatuses = new Set(ctx.params.taskStatuses);
  const wantedProjects = new Set(ctx.params.projectIds);
  let list = all.filter((item) => (wantedStatuses.size === 0 ? true : wantedStatuses.has(item.status)));
  if (wantedProjects.size > 0) list = list.filter((item) => item.projectId !== '' && wantedProjects.has(item.projectId));
  if (ctx.hasPeriod) list = list.filter((item) => item.plannedEnd !== null && item.plannedEnd >= ctx.from && item.plannedEnd <= ctx.to);
  // Mặc định không liệt kê việc đã huỷ (không có ý nghĩa với người làm); chọn trạng thái "huỷ" thì vẫn hiện.
  if (wantedStatuses.size === 0) list = list.filter((item) => item.status !== 'cancelled');

  const today = ctx.today;
  const open = list.filter((item) => isOpen(item.status));
  const overdue = open.filter((item) => isOverdue(asItem(item), today));
  const soon = open.filter((item) => isDueSoon(asItem(item), today, 7));
  const done = list.filter((item) => item.status === 'done');
  const counted = list.filter((item) => item.status !== 'cancelled');
  const completion = counted.length > 0 ? Math.round(counted.reduce((sum, item) => sum + item.percent, 0) / counted.length) : 0;

  const sorted = [...list].sort((a, b) => {
    const rank = (item: MyItem) => (isOpen(item.status) ? (isOverdue(asItem(item), today) ? 0 : 1) : 2);
    return rank(a) - rank(b) || (a.plannedEnd ?? '9999').localeCompare(b.plannedEnd ?? '9999') || a.code.localeCompare(b.code);
  });

  const byStatus = groupBy(list, (item) => item.status);
  const statusKeys = [...ctx.labels.workItem.keys()].filter((key) => byStatus.has(key));
  for (const key of byStatus.keys()) if (!statusKeys.includes(key)) statusKeys.push(key);

  const byProject = groupBy(list, (item) => item.projectCode);
  const projectRows: ReportRow[] = [...byProject.entries()]
    .map(([code, items]) => {
      const stats = itemStats(items.map(toStatItem), today);
      return {
        code,
        name: items[0]?.projectName ?? '',
        open: stats.open,
        overdue: stats.overdue > 0 ? { v: stats.overdue, tone: 'bad' as const } : 0,
        soon: stats.dueSoon,
        done: stats.done,
        percent: Math.round(items.filter((item) => item.status !== 'cancelled').reduce((sum, item) => sum + item.percent, 0) / Math.max(1, items.filter((item) => item.status !== 'cancelled').length)),
      };
    })
    .sort((a, b) => Number(typeof b.overdue === 'object' ? b.overdue.v : b.overdue) - Number(typeof a.overdue === 'object' ? a.overdue.v : a.overdue) || b.open - a.open);

  const blocks: ReportBlock[] = [
    {
      type: 'kpis',
      title: 'Tổng quan công việc của tôi',
      items: [
        { label: 'Tổng số việc', value: list.length, format: 'number' },
        { label: 'Đang mở', value: open.length, format: 'number', tone: 'info' },
        { label: 'Quá hạn', value: overdue.length, format: 'number', tone: overdue.length > 0 ? 'bad' : 'good' },
        { label: 'Sắp đến hạn (7 ngày)', value: soon.length, format: 'number', tone: soon.length > 0 ? 'warn' : 'default' },
        { label: 'Đã hoàn thành', value: done.length, format: 'number', tone: 'good' },
        { label: '% hoàn thành trung bình', value: completion, format: 'percent' },
      ],
    },
  ];
  if (list.length > 0) {
    blocks.push({
      type: 'chart',
      title: 'Công việc theo trạng thái',
      kind: 'pie',
      labels: statusKeys.map((key) => workItemStatusLabel(ctx, key)),
      series: [{ name: 'Số việc', values: statusKeys.map((key) => byStatus.get(key)?.length ?? 0), pointTones: statusKeys.map(workItemTone) }],
    });
    if (projectRows.length > 1) {
      blocks.push({
        type: 'chart',
        title: 'Việc đang mở và quá hạn theo dự án',
        kind: 'hbar',
        labels: projectRows.slice(0, 12).map((row) => String(row['code'])),
        series: [
          { name: 'Đang mở', values: projectRows.slice(0, 12).map((row) => Number(row['open'] ?? 0)) },
          { name: 'Quá hạn', tone: 'bad', values: projectRows.slice(0, 12).map((row) => Number(typeof row['overdue'] === 'object' ? (row['overdue'] as { v: number }).v : row['overdue'])) },
        ],
      });
    }
  }
  blocks.push({
    type: 'table',
    title: 'Tổng hợp theo dự án',
    columns: [
      { key: 'code', label: 'Dự án', width: 16 },
      { key: 'name', label: 'Tên dự án', width: 40, wrap: true },
      { key: 'open', label: 'Đang mở', format: 'number', width: 11 },
      { key: 'overdue', label: 'Quá hạn', format: 'number', width: 11 },
      { key: 'soon', label: 'Sắp đến hạn', format: 'number', width: 12 },
      { key: 'done', label: 'Đã xong', format: 'number', width: 11 },
      { key: 'percent', label: '% hoàn thành', format: 'percent', width: 18, bar: true },
    ],
    rows: projectRows,
    emptyText: 'Bạn chưa có công việc nào trong phạm vi và bộ lọc đã chọn.',
  });
  blocks.push({
    type: 'table',
    title: 'Danh sách công việc',
    note: ctx.data.itemsTruncated ? 'Danh sách quá dài nên chỉ hiện một phần đầu; hãy thu hẹp theo dự án hoặc kỳ.' : undefined,
    columns: [
      { key: 'project', label: 'Dự án', width: 15 },
      { key: 'code', label: 'Mã việc', width: 13 },
      { key: 'title', label: 'Công việc', width: 46, wrap: true },
      { key: 'priority', label: 'Ưu tiên', width: 12, align: 'center' },
      { key: 'status', label: 'Trạng thái', width: 14, align: 'center' },
      { key: 'start', label: 'Bắt đầu', format: 'date', width: 12 },
      { key: 'end', label: 'Hạn hoàn thành', format: 'date', width: 13 },
      { key: 'timing', label: 'Còn / trễ', width: 15, align: 'center' },
      { key: 'percent', label: '% hoàn thành', format: 'percent', width: 18, bar: true },
    ],
    rows: sorted.map((item) => ({
      project: item.projectCode,
      code: item.code,
      title: item.title,
      priority: { v: priorityLabel(ctx, item.priority), tone: priorityTone(item.priority) },
      status: { v: workItemStatusLabel(ctx, item.status), tone: workItemTone(item.status) },
      start: item.plannedStart,
      end: item.plannedEnd,
      timing: timingCell(item, today),
      percent: item.percent,
    })),
    emptyText: 'Bạn chưa có công việc nào trong phạm vi và bộ lọc đã chọn.',
  });

  if (ctx.params.taskStatuses.length > 0) ctx.filters.push({ label: 'Trạng thái việc', value: ctx.params.taskStatuses.map((status) => workItemStatusLabel(ctx, status)).join(', ') });
  return documentOf(ctx, {
    title: 'Công việc của tôi',
    subtitle: `${ctx.userName} · tính đến ${dayText(today)}`,
    fileParts: ['CongViecCuaToi', 'CaNhan'],
    orientation: 'landscape',
    period: ctx.hasPeriod,
    blocks,
  });
}

/** Chuyển `MyItem` sang dạng `RcWorkItem` tối thiểu để dùng lại `itemStats`. */
function toStatItem(item: MyItem): RcWorkItem {
  return {
    id: item.code,
    projectId: item.projectId,
    parentId: null,
    code: item.code,
    title: item.title,
    itemType: item.itemType as RcWorkItem['itemType'],
    status: item.status,
    priority: item.priority,
    assigneeUserId: null,
    participantIds: [],
    plannedStart: item.plannedStart,
    plannedEnd: item.plannedEnd,
    actualStart: null,
    actualEnd: null,
    progressPercent: item.percent,
    estimateHours: item.hours,
    estimatedCost: null,
    actualCost: 0,
    updatedAt: '',
  };
}

/* ------------------------------------------------------------------ 2. Nhật ký báo cáo tiến độ */

/** Số ngày thứ Hai–thứ Sáu trong `[from, to]` (không xét lịch nghỉ lễ riêng của tenant). */
export function weekdaysBetween(from: string, to: string): string[] {
  const days: string[] = [];
  for (let n = dayNumber(from); n <= dayNumber(to) && days.length < 800; n++) {
    const weekday = (n + 3) % 7; // 0 = thứ Hai
    if (weekday <= 4) days.push(addDays('1970-01-01', n));
  }
  return days;
}

export function buildMyProgressLog(ctx: ReportContext): ReportDocument {
  const rows = [...ctx.data.progress].sort((a, b) => b.reportedOn.localeCompare(a.reportedOn) || b.createdAt.localeCompare(a.createdAt));
  const reportedDays = new Set(rows.map((row) => row.reportedOn));
  const items = new Set(rows.map((row) => row.workItemId));
  const projects = new Set(rows.map((row) => row.projectId));
  const lastDay = ctx.to < ctx.today ? ctx.to : ctx.today;
  const workdays = ctx.from <= lastDay ? weekdaysBetween(ctx.from, lastDay) : [];
  const missing = workdays.filter((day) => !reportedDays.has(day));

  // Biểu đồ: theo ngày nếu kỳ ngắn, theo tuần nếu dài.
  const span = daysBetween(ctx.from, ctx.to) + 1;
  const perWeek = span > 35;
  const buckets = new Map<string, number>();
  const labelOf = (day: string) => {
    if (!perWeek) return `${day.slice(8, 10)}/${day.slice(5, 7)}`;
    const monday = addDays(day, -((dayNumber(day) + 3) % 7));
    return `${monday.slice(8, 10)}/${monday.slice(5, 7)}`;
  };
  const order: string[] = [];
  const step = perWeek ? 7 : 1;
  const start = perWeek ? addDays(ctx.from, -((dayNumber(ctx.from) + 3) % 7)) : ctx.from;
  for (let n = dayNumber(start); n <= dayNumber(ctx.to) && order.length < 120; n += step) {
    const label = labelOf(addDays('1970-01-01', n));
    if (!buckets.has(label)) {
      buckets.set(label, 0);
      order.push(label);
    }
  }
  for (const row of rows) {
    const label = labelOf(row.reportedOn);
    if (buckets.has(label)) buckets.set(label, (buckets.get(label) ?? 0) + 1);
  }

  const byProject = groupBy(rows, (row) => row.projectId);
  const blocks: ReportBlock[] = [
    {
      type: 'kpis',
      title: 'Tổng quan báo cáo tiến độ của tôi',
      items: [
        { label: 'Số lần báo cáo', value: rows.length, format: 'number' },
        { label: 'Số ngày có báo cáo', value: reportedDays.size, format: 'number', tone: 'info' },
        { label: 'Số công việc đã báo cáo', value: items.size, format: 'number' },
        { label: 'Số dự án', value: projects.size, format: 'number' },
        {
          label: 'Ngày làm việc chưa báo cáo',
          value: missing.length,
          format: 'number',
          tone: missing.length > 0 ? 'warn' : 'good',
          hint: 'Tính các ngày thứ Hai đến thứ Sáu trong kỳ, đến hôm nay',
        },
      ],
    },
  ];
  if (rows.length > 0) {
    blocks.push({
      type: 'chart',
      title: perWeek ? 'Số lần báo cáo theo tuần' : 'Số lần báo cáo theo ngày',
      kind: 'bar',
      labels: order,
      series: [{ name: 'Số lần báo cáo', values: order.map((label) => buckets.get(label) ?? 0) }],
    });
  }
  blocks.push({
    type: 'table',
    title: 'Tổng hợp theo dự án',
    columns: [
      { key: 'code', label: 'Dự án', width: 16 },
      { key: 'name', label: 'Tên dự án', width: 44, wrap: true },
      { key: 'count', label: 'Số lần báo cáo', format: 'number', width: 14 },
      { key: 'items', label: 'Số công việc', format: 'number', width: 13 },
      { key: 'last', label: 'Lần cuối', format: 'date', width: 13 },
    ],
    rows: [...byProject.values()].map((list) => ({
      code: list[0]?.projectCode ?? '',
      name: list[0]?.projectName ?? '',
      count: list.length,
      items: new Set(list.map((row) => row.workItemId)).size,
      last: list.reduce((max, row) => (row.reportedOn > max ? row.reportedOn : max), ''),
    })),
    emptyText: 'Không có báo cáo tiến độ nào trong kỳ.',
  });
  blocks.push({
    type: 'table',
    title: 'Nhật ký báo cáo',
    note: ctx.data.progressTruncated ? 'Kỳ có quá nhiều báo cáo nên chỉ hiện phần mới nhất; hãy thu hẹp kỳ.' : undefined,
    columns: [
      { key: 'day', label: 'Ngày báo cáo', format: 'date', width: 13 },
      { key: 'project', label: 'Dự án', width: 15 },
      { key: 'item', label: 'Công việc', width: 40, wrap: true },
      { key: 'percent', label: '% báo cáo', format: 'percent', width: 18, bar: true },
      { key: 'text', label: 'Nội dung báo cáo', width: 64, wrap: true },
    ],
    rows: rows.map((row) => ({
      day: row.reportedOn,
      project: row.projectCode,
      item: `${row.workItemCode} · ${row.workItemTitle}`,
      percent: row.percent,
      text: row.description ?? '',
    })),
    emptyText: 'Không có báo cáo tiến độ nào trong kỳ.',
  });
  return documentOf(ctx, {
    title: 'Nhật ký báo cáo tiến độ cá nhân',
    subtitle: `${ctx.userName} · ${dayText(ctx.from)} – ${dayText(ctx.to)}`,
    fileParts: ['NhatKyBaoCaoTienDo', 'CaNhan'],
    orientation: 'landscape',
    blocks,
  });
}

/* ------------------------------------------------------------------ 3. Khối lượng công việc cá nhân */

export function buildMyWorkload(ctx: ReportContext): ReportDocument {
  const open = myItems(ctx).filter((item) => isOpen(item.status) && item.itemType !== 'phase');
  const today = ctx.today;
  const high = (item: MyItem) => item.priority === 'high' || item.priority === 'urgent';
  const hours = open.reduce((sum, item) => sum + (item.hours ?? 0), 0);

  const bucketOf = (item: MyItem): WeekBucket => weekBucketOf(item.plannedEnd, today);
  const buckets = new Map<WeekBucket, MyItem[]>(WEEK_BUCKETS.map((bucket) => [bucket, []]));
  for (const item of open) buckets.get(bucketOf(item))?.push(item);
  const bucketRows: ReportRow[] = WEEK_BUCKETS.map((bucket) => {
    const list = buckets.get(bucket) ?? [];
    return {
      bucket: { v: WEEK_BUCKET_LABELS[bucket], tone: bucket === 'overdue' && list.length > 0 ? ('bad' as const) : undefined },
      count: list.length,
      high: list.filter(high).length,
      hours: Math.round(list.reduce((sum, item) => sum + (item.hours ?? 0), 0) * 10) / 10,
    };
  });

  const priorityCounts = new Map<string, number>();
  for (const item of open) priorityCounts.set(item.priority, (priorityCounts.get(item.priority) ?? 0) + 1);
  const priorityKeys = [...ctx.labels.priority.keys()].filter((key) => priorityCounts.has(key));
  for (const key of priorityCounts.keys()) if (!priorityKeys.includes(key)) priorityKeys.push(key);

  const byProject = groupBy(open, (item) => item.projectCode);
  const top = [...open]
    .sort((a, b) => Number(high(b)) - Number(high(a)) || (a.plannedEnd ?? '9999').localeCompare(b.plannedEnd ?? '9999'))
    .slice(0, 20);

  const blocks: ReportBlock[] = [
    {
      type: 'kpis',
      title: 'Khối lượng công việc của tôi',
      items: [
        { label: 'Việc đang mở', value: open.length, format: 'number', tone: 'info' },
        { label: 'Ưu tiên cao / khẩn', value: open.filter(high).length, format: 'number', tone: open.some(high) ? 'warn' : 'default' },
        { label: 'Quá hạn', value: (buckets.get('overdue') ?? []).length, format: 'number', tone: (buckets.get('overdue') ?? []).length > 0 ? 'bad' : 'good' },
        { label: 'Đến hạn tuần này', value: (buckets.get('thisWeek') ?? []).length, format: 'number' },
        { label: 'Giờ ước tính còn lại', value: Math.round(hours * 10) / 10, format: 'hours', hint: 'Cộng giờ ước tính của các việc có khai báo' },
        { label: 'Chưa có hạn', value: (buckets.get('noDate') ?? []).length, format: 'number', tone: (buckets.get('noDate') ?? []).length > 0 ? 'warn' : 'default' },
      ],
    },
  ];
  if (open.length > 0) {
    blocks.push({
      type: 'chart',
      title: 'Việc đang mở theo tuần đến hạn và mức ưu tiên',
      kind: 'stacked',
      labels: WEEK_BUCKETS.map((bucket) => WEEK_BUCKET_LABELS[bucket]),
      series: [
        { name: 'Ưu tiên cao / khẩn', tone: 'bad', values: WEEK_BUCKETS.map((bucket) => (buckets.get(bucket) ?? []).filter(high).length) },
        { name: 'Các mức còn lại', tone: 'info', values: WEEK_BUCKETS.map((bucket) => (buckets.get(bucket) ?? []).filter((item) => !high(item)).length) },
      ],
    });
    blocks.push({
      type: 'chart',
      title: 'Việc đang mở theo mức ưu tiên',
      kind: 'pie',
      labels: priorityKeys.map((key) => priorityLabel(ctx, key)),
      series: [{ name: 'Số việc', values: priorityKeys.map((key) => priorityCounts.get(key) ?? 0), pointTones: priorityKeys.map(priorityTone) }],
    });
  }
  blocks.push({
    type: 'table',
    title: 'Theo tuần đến hạn',
    columns: [
      { key: 'bucket', label: 'Thời điểm đến hạn', width: 24 },
      { key: 'count', label: 'Số việc', format: 'number', width: 12 },
      { key: 'high', label: 'Ưu tiên cao / khẩn', format: 'number', width: 18 },
      { key: 'hours', label: 'Giờ ước tính', format: 'hours', width: 16 },
    ],
    rows: bucketRows,
    totals: { bucket: 'Tổng', count: open.length, high: open.filter(high).length, hours: Math.round(hours * 10) / 10 },
  });
  blocks.push({
    type: 'table',
    title: 'Theo dự án',
    columns: [
      { key: 'code', label: 'Dự án', width: 16 },
      { key: 'name', label: 'Tên dự án', width: 44, wrap: true },
      { key: 'open', label: 'Việc mở', format: 'number', width: 11 },
      { key: 'overdue', label: 'Quá hạn', format: 'number', width: 11 },
      { key: 'hours', label: 'Giờ ước tính', format: 'hours', width: 14 },
    ],
    rows: [...byProject.entries()]
      .map(([code, list]) => ({
        code,
        name: list[0]?.projectName ?? '',
        open: list.length,
        overdue: list.filter((item) => isOverdue(asItem(item), today)).length,
        hours: Math.round(list.reduce((sum, item) => sum + (item.hours ?? 0), 0) * 10) / 10,
      }))
      .sort((a, b) => b.open - a.open),
    emptyText: 'Bạn không có việc nào đang mở.',
  });
  blocks.push({
    type: 'table',
    title: 'Việc nên làm trước (ưu tiên cao, hạn gần nhất)',
    columns: [
      { key: 'end', label: 'Hạn', format: 'date', width: 12 },
      { key: 'project', label: 'Dự án', width: 15 },
      { key: 'title', label: 'Công việc', width: 52, wrap: true },
      { key: 'priority', label: 'Ưu tiên', width: 12, align: 'center' },
      { key: 'status', label: 'Trạng thái', width: 14, align: 'center' },
      { key: 'percent', label: '% hoàn thành', format: 'percent', width: 18, bar: true },
    ],
    rows: top.map((item) => ({
      end: item.plannedEnd,
      project: item.projectCode,
      title: `${item.code} · ${item.title}`,
      priority: { v: priorityLabel(ctx, item.priority), tone: priorityTone(item.priority) },
      status: { v: workItemStatusLabel(ctx, item.status), tone: workItemTone(item.status) },
      percent: item.percent,
    })),
    emptyText: 'Bạn không có việc nào đang mở.',
  });
  void percentOf;
  void personName;
  void isClosed;
  return documentOf(ctx, {
    title: 'Khối lượng công việc cá nhân',
    subtitle: `${ctx.userName} · tính đến ${dayText(today)}`,
    fileParts: ['KhoiLuongCongViec', 'CaNhan'],
    orientation: 'landscape',
    period: false,
    blocks,
  });
}
