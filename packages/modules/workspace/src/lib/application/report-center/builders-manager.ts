import type { ReportBlock, ReportDocument, ReportRow, ReportTone } from '@enterprise-platform/contracts-workspace';
import type { RcProject, RcWorkItem } from './report-center.port.js';
import {
  NO_UNIT_LABEL,
  dayText,
  documentOf,
  groupBy,
  percentOf,
  personName,
  priorityLabel,
  projectStatusLabel,
  statsByProject,
  unitName,
  workItemStatusLabel,
  type ReportContext,
} from './report-context.js';
import {
  addDays,
  daysLate,
  healthOf,
  isClosed,
  isDueSoon,
  isOpen,
  isOverdue,
  itemStats,
  mondayOf,
  moneyOf,
  priorityTone,
  projectTone,
  workItemTone,
} from './report-metrics.js';

const DETAIL_LIMIT = 300;
const OVERDUE_LIMIT = 500;

const projectOf = (ctx: ReportContext): Map<string, RcProject> => new Map(ctx.data.projects.map((project) => [project.id, project]));

function overdueTone(count: number): ReportTone {
  return count > 0 ? 'bad' : 'good';
}

/* ------------------------------------------------------------------ 5. Tiến độ theo thành viên */

export function buildMemberProgress(ctx: ReportContext): ReportDocument {
  const today = ctx.today;
  const weekEnd = addDays(mondayOf(today), 6);
  const projects = projectOf(ctx);
  let items = ctx.data.items.filter((item) => item.assigneeUserId);
  if (ctx.params.userId) items = items.filter((item) => item.assigneeUserId === ctx.params.userId);
  if (ctx.params.unitIds.length > 0) {
    items = items.filter((item) => (ctx.people.get(item.assigneeUserId ?? '')?.orgNodeIds ?? []).some((id) => ctx.unitSet.has(id)));
  }
  const byPerson = groupBy(items, (item) => item.assigneeUserId ?? '');
  const doneInPeriod = (item: RcWorkItem) => item.status === 'done' && (item.actualEnd ?? item.updatedAt.slice(0, 10)) >= ctx.from && (item.actualEnd ?? item.updatedAt.slice(0, 10)) <= ctx.to;

  const rows = [...byPerson.entries()]
    .map(([userId, list]) => {
      const s = itemStats(list, today);
      return {
        userId,
        name: personName(ctx, userId) || '(không rõ)',
        unit: ctx.people.get(userId)?.unitNames.join(', ') ?? '',
        projects: new Set(list.map((item) => item.projectId)).size,
        open: s.open,
        inProgress: s.inProgress,
        week: list.filter((item) => isOpen(item.status) && item.plannedEnd !== null && item.plannedEnd >= today && item.plannedEnd <= weekEnd).length,
        overdue: s.overdue,
        done: list.filter(doneInPeriod).length,
        hours: s.estimateHours,
        percent: s.openAveragePercent,
      };
    })
    .sort((a, b) => b.overdue - a.overdue || b.open - a.open || a.name.localeCompare(b.name, 'vi'));

  const total = itemStats(items, today);
  const tableRows: ReportRow[] = rows.map((row) => ({
    name: row.name,
    unit: row.unit,
    projects: row.projects,
    open: row.open,
    inProgress: row.inProgress,
    week: row.week,
    overdue: row.overdue > 0 ? { v: row.overdue, tone: 'bad' as const } : 0,
    done: row.done,
    hours: row.hours,
    percent: row.percent,
  }));

  const detail = items
    .filter((item) => item.itemType !== 'phase' && isOpen(item.status) && (item.status !== 'todo' || isOverdue(item, today)))
    .sort(
      (a, b) =>
        personName(ctx, a.assigneeUserId).localeCompare(personName(ctx, b.assigneeUserId), 'vi') ||
        (a.plannedEnd ?? '9999').localeCompare(b.plannedEnd ?? '9999'),
    );
  const statusFilter = new Set(ctx.params.taskStatuses);
  const detailFiltered = statusFilter.size > 0 ? detail.filter((item) => statusFilter.has(item.status)) : detail;

  const blocks: ReportBlock[] = [
    {
      type: 'kpis',
      title: 'Tổng quan nhân sự đang làm việc',
      items: [
        { label: 'Số người có việc', value: rows.length, format: 'number' },
        { label: 'Việc đang mở', value: total.open, format: 'number', tone: 'info' },
        { label: 'Việc quá hạn', value: total.overdue, format: 'number', tone: overdueTone(total.overdue) },
        { label: 'Đến hạn tuần này', value: rows.reduce((sum, row) => sum + row.week, 0), format: 'number' },
        { label: 'Đã hoàn thành trong kỳ', value: rows.reduce((sum, row) => sum + row.done, 0), format: 'number', tone: 'good' },
        { label: 'Giờ ước tính còn lại', value: total.estimateHours, format: 'hours' },
      ],
    },
  ];
  if (rows.length > 0) {
    const top = rows.slice(0, 15);
    blocks.push({
      type: 'chart',
      title: 'Việc đang mở và quá hạn theo người (15 người nhiều việc nhất)',
      kind: 'hbar',
      labels: top.map((row) => row.name),
      series: [
        { name: 'Đang mở', values: top.map((row) => row.open) },
        { name: 'Quá hạn', tone: 'bad', values: top.map((row) => row.overdue) },
      ],
    });
  }
  blocks.push({
    type: 'table',
    title: 'Tiến độ theo thành viên',
    columns: [
      { key: 'name', label: 'Thành viên', width: 26 },
      { key: 'unit', label: 'Phòng ban', width: 22, wrap: true },
      { key: 'projects', label: 'Số dự án', format: 'number', width: 9 },
      { key: 'open', label: 'Việc mở', format: 'number', width: 9 },
      { key: 'inProgress', label: 'Đang làm', format: 'number', width: 9 },
      { key: 'week', label: 'Đến hạn tuần này', format: 'number', width: 11 },
      { key: 'overdue', label: 'Quá hạn', format: 'number', width: 9 },
      { key: 'done', label: 'Xong trong kỳ', format: 'number', width: 10 },
      { key: 'hours', label: 'Giờ ước tính', format: 'hours', width: 12 },
      { key: 'percent', label: '% TB việc mở', format: 'percent', width: 18, bar: true },
    ],
    rows: tableRows,
    ...(rows.length > 0
      ? {
          totals: {
            name: 'Tổng',
            unit: '',
            projects: new Set(items.map((item) => item.projectId)).size,
            open: total.open,
            inProgress: total.inProgress,
            week: rows.reduce((sum, row) => sum + row.week, 0),
            overdue: total.overdue,
            done: rows.reduce((sum, row) => sum + row.done, 0),
            hours: total.estimateHours,
            percent: total.openAveragePercent,
          },
        }
      : {}),
    emptyText: 'Không có công việc nào được giao trong phạm vi đã chọn.',
  });
  blocks.push({
    type: 'table',
    title: 'Ai đang làm gì',
    note:
      detailFiltered.length > DETAIL_LIMIT
        ? `Chỉ hiện ${DETAIL_LIMIT} việc đầu trong ${detailFiltered.length} việc. Liệt kê việc đang làm, chờ duyệt, vướng mắc và việc quá hạn.`
        : 'Liệt kê việc đang làm, chờ duyệt, vướng mắc và việc quá hạn của từng người.',
    columns: [
      { key: 'who', label: 'Người phụ trách', width: 22 },
      { key: 'project', label: 'Dự án', width: 15 },
      { key: 'title', label: 'Công việc', width: 44, wrap: true },
      { key: 'status', label: 'Trạng thái', width: 14, align: 'center' },
      { key: 'end', label: 'Hạn', format: 'date', width: 12 },
      { key: 'late', label: 'Trễ', format: 'days', width: 10 },
      { key: 'percent', label: '% hoàn thành', format: 'percent', width: 18, bar: true },
    ],
    rows: detailFiltered.slice(0, DETAIL_LIMIT).map((item) => ({
      who: personName(ctx, item.assigneeUserId),
      project: projects.get(item.projectId)?.code ?? '',
      title: `${item.code} · ${item.title}`,
      status: { v: workItemStatusLabel(ctx, item.status), tone: workItemTone(item.status) },
      end: item.plannedEnd,
      late: daysLate(item, today) || null,
      percent: item.progressPercent,
    })),
    emptyText: 'Không có việc nào đang thực hiện.',
  });
  if (ctx.params.userId) ctx.filters.push({ label: 'Người', value: personName(ctx, ctx.params.userId) });
  return documentOf(ctx, {
    title: 'Tiến độ công việc theo thành viên',
    subtitle: `Tính đến ${dayText(today)}`,
    fileParts: ['TienDoTheoThanhVien', ctx.level === 'tenant' ? 'ToanCongTy' : 'PhamViQuanLy'],
    orientation: 'landscape',
    blocks,
  });
}

/* ------------------------------------------------------------------ 6. Công việc quá hạn và sắp đến hạn */

export function buildOverdueUpcoming(ctx: ReportContext): ReportDocument {
  const today = ctx.today;
  const horizonEnd = ctx.hasPeriod && ctx.to >= today ? ctx.to : addDays(today, 14);
  const horizonDays = Math.max(1, Math.round((Date.parse(horizonEnd) - Date.parse(today)) / 86_400_000));
  const projects = projectOf(ctx);
  let items = ctx.data.items.filter((item) => item.itemType !== 'phase');
  if (ctx.params.userId) items = items.filter((item) => item.assigneeUserId === ctx.params.userId);
  const statusFilter = new Set(ctx.params.taskStatuses);
  if (statusFilter.size > 0) items = items.filter((item) => statusFilter.has(item.status));

  const overdue = items.filter((item) => isOverdue(item, today)).sort((a, b) => daysLate(b, today) - daysLate(a, today));
  const upcoming = items.filter((item) => isDueSoon(item, today, horizonDays)).sort((a, b) => (a.plannedEnd ?? '').localeCompare(b.plannedEnd ?? ''));
  const severe = overdue.filter((item) => daysLate(item, today) > 14);

  const bucketOf = (late: number) => (late <= 7 ? '1–7 ngày' : late <= 14 ? '8–14 ngày' : late <= 30 ? '15–30 ngày' : 'Trên 30 ngày');
  const bucketLabels = ['1–7 ngày', '8–14 ngày', '15–30 ngày', 'Trên 30 ngày'];
  const bucketCounts = bucketLabels.map((label) => overdue.filter((item) => bucketOf(daysLate(item, today)) === label).length);

  const byProject = groupBy([...overdue, ...upcoming], (item) => item.projectId);
  const projectRows = [...byProject.entries()]
    .map(([projectId, list]) => ({
      code: projects.get(projectId)?.code ?? '',
      overdue: list.filter((item) => isOverdue(item, today)).length,
      upcoming: list.filter((item) => !isOverdue(item, today)).length,
    }))
    .sort((a, b) => b.overdue - a.overdue || b.upcoming - a.upcoming)
    .slice(0, 12);
  const byPerson = groupBy(overdue, (item) => item.assigneeUserId ?? '');
  const personRows = [...byPerson.entries()]
    .map(([userId, list]) => ({ name: personName(ctx, userId) || 'Chưa giao', count: list.length }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 12);

  const columns = (late: boolean) =>
    [
      { key: 'project', label: 'Dự án', width: 15 },
      { key: 'title', label: 'Công việc', width: 46, wrap: true },
      { key: 'who', label: 'Người phụ trách', width: 22 },
      { key: 'end', label: 'Hạn', format: 'date' as const, width: 12 },
      late ? { key: 'late', label: 'Trễ', format: 'days' as const, width: 10 } : { key: 'left', label: 'Còn', format: 'days' as const, width: 10 },
      { key: 'priority', label: 'Ưu tiên', width: 11, align: 'center' as const },
      { key: 'status', label: 'Trạng thái', width: 14, align: 'center' as const },
      { key: 'percent', label: '% hoàn thành', format: 'percent' as const, width: 18, bar: true },
    ] as const;
  const rowOf = (item: RcWorkItem, late: boolean): ReportRow => ({
    project: projects.get(item.projectId)?.code ?? '',
    title: `${item.code} · ${item.title}`,
    who: personName(ctx, item.assigneeUserId) || 'Chưa giao',
    end: item.plannedEnd,
    ...(late ? { late: daysLate(item, today) } : { left: Math.round((Date.parse(item.plannedEnd ?? today) - Date.parse(today)) / 86_400_000) }),
    priority: { v: priorityLabel(ctx, item.priority), tone: priorityTone(item.priority) },
    status: { v: workItemStatusLabel(ctx, item.status), tone: workItemTone(item.status) },
    percent: item.progressPercent,
  });

  const blocks: ReportBlock[] = [
    {
      type: 'kpis',
      title: 'Tổng quan',
      items: [
        { label: 'Việc quá hạn', value: overdue.length, format: 'number', tone: overdueTone(overdue.length) },
        { label: 'Quá hạn trên 14 ngày', value: severe.length, format: 'number', tone: severe.length > 0 ? 'bad' : 'good' },
        { label: `Sắp đến hạn (${horizonDays} ngày tới)`, value: upcoming.length, format: 'number', tone: upcoming.length > 0 ? 'warn' : 'default', hint: `Đến ${dayText(horizonEnd)}` },
        { label: 'Dự án có việc quá hạn', value: new Set(overdue.map((item) => item.projectId)).size, format: 'number' },
        { label: 'Người có việc quá hạn', value: new Set(overdue.map((item) => item.assigneeUserId ?? '')).size, format: 'number' },
      ],
    },
  ];
  if (overdue.length + upcoming.length > 0) {
    if (projectRows.length > 0) {
      blocks.push({
        type: 'chart',
        title: 'Quá hạn và sắp đến hạn theo dự án',
        kind: 'stacked',
        labels: projectRows.map((row) => row.code),
        series: [
          { name: 'Quá hạn', tone: 'bad', values: projectRows.map((row) => row.overdue) },
          { name: 'Sắp đến hạn', tone: 'warn', values: projectRows.map((row) => row.upcoming) },
        ],
      });
    }
    if (overdue.length > 0) {
      blocks.push({ type: 'chart', title: 'Việc quá hạn theo số ngày trễ', kind: 'pie', labels: bucketLabels, series: [{ name: 'Số việc', values: bucketCounts }] });
      blocks.push({ type: 'chart', title: 'Việc quá hạn theo người phụ trách', kind: 'hbar', labels: personRows.map((row) => row.name), series: [{ name: 'Quá hạn', tone: 'bad', values: personRows.map((row) => row.count) }] });
    }
  }
  blocks.push({
    type: 'table',
    title: 'Công việc quá hạn',
    note: overdue.length > OVERDUE_LIMIT ? `Chỉ hiện ${OVERDUE_LIMIT} việc trễ nhiều nhất trong ${overdue.length} việc.` : undefined,
    columns: [...columns(true)],
    rows: overdue.slice(0, OVERDUE_LIMIT).map((item) => rowOf(item, true)),
    emptyText: 'Không có công việc nào quá hạn.',
  });
  blocks.push({
    type: 'table',
    title: `Công việc sắp đến hạn (đến ${dayText(horizonEnd)})`,
    columns: [...columns(false)],
    rows: upcoming.slice(0, OVERDUE_LIMIT).map((item) => rowOf(item, false)),
    emptyText: 'Không có công việc nào sắp đến hạn.',
  });
  if (ctx.params.userId) ctx.filters.push({ label: 'Người', value: personName(ctx, ctx.params.userId) });
  return documentOf(ctx, {
    title: 'Công việc quá hạn và sắp đến hạn',
    subtitle: `Tính đến ${dayText(today)}`,
    fileParts: ['QuaHanVaSapDenHan', ctx.level === 'tenant' ? 'ToanCongTy' : 'PhamViQuanLy'],
    orientation: 'landscape',
    period: false,
    blocks,
  });
}

/* ------------------------------------------------------------------ 7. Báo cáo theo phòng ban */

export function buildByDepartment(ctx: ReportContext): ReportDocument {
  const today = ctx.today;
  const statsMap = statsByProject(ctx.data.items, today);
  const unitKey = (project: RcProject) => project.orgUnitId ?? '';
  const byUnit = groupBy(ctx.data.projects, unitKey);
  const membersByProject = groupBy(ctx.data.members, (member) => member.projectId);

  const rows = [...byUnit.entries()]
    .map(([unitId, list]) => {
      const itemStatsSum = list.reduce(
        (acc, project) => {
          const s = statsMap.get(project.id);
          return { total: acc.total + ((s?.total ?? 0) - (s?.cancelled ?? 0)), overdue: acc.overdue + (s?.overdue ?? 0), open: acc.open + (s?.open ?? 0) };
        },
        { total: 0, overdue: 0, open: 0 },
      );
      const people = new Set(list.flatMap((project) => (membersByProject.get(project.id) ?? []).map((member) => member.userId)));
      const visibleValue = list.filter((project) => ctx.moneyVisible(project.id)).reduce((sum, project) => sum + (project.contractValue ?? 0), 0);
      const running = list.filter((project) => project.status === 'active' || project.status === 'on_hold');
      const progressSource = list.filter((project) => project.status !== 'planning');
      return {
        unitId,
        name: unitId ? unitName(ctx, unitId) || '(đơn vị đã xoá)' : NO_UNIT_LABEL,
        count: list.length,
        running: running.length,
        completed: list.filter((project) => project.status === 'completed').length,
        items: itemStatsSum.total,
        overdue: itemStatsSum.overdue,
        progress: progressSource.length > 0 ? Math.round(progressSource.reduce((sum, project) => sum + (project.status === 'completed' ? 100 : project.progressPercent), 0) / progressSource.length) : 0,
        people: people.size,
        value: visibleValue,
        valueKnown: list.some((project) => ctx.moneyVisible(project.id)),
      };
    })
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'vi'));

  const showMoney = rows.some((row) => row.valueKnown);
  const projects = ctx.data.projects;
  const itemsTotal = rows.reduce((sum, row) => sum + row.items, 0);
  const blocks: ReportBlock[] = [
    {
      type: 'kpis',
      title: 'Tổng quan theo phòng ban',
      items: [
        { label: 'Số phòng ban có dự án', value: rows.filter((row) => row.unitId).length, format: 'number' },
        { label: 'Số dự án', value: projects.length, format: 'number', tone: 'info' },
        { label: 'Số công việc', value: itemsTotal, format: 'number' },
        { label: 'Việc quá hạn', value: rows.reduce((sum, row) => sum + row.overdue, 0), format: 'number', tone: overdueTone(rows.reduce((sum, row) => sum + row.overdue, 0)) },
        ...(showMoney ? [{ label: 'Tổng giá trị hợp đồng', value: rows.reduce((sum, row) => sum + row.value, 0), format: 'money' as const }] : []),
      ],
    },
  ];
  if (rows.length > 0) {
    blocks.push({ type: 'chart', title: 'Tiến độ trung bình theo phòng ban', kind: 'hbar', format: 'percent', labels: rows.map((row) => row.name), series: [{ name: 'Tiến độ TB', values: rows.map((row) => row.progress) }] });
    blocks.push({
      type: 'chart',
      title: 'Dự án đang chạy và việc quá hạn theo phòng ban',
      kind: 'bar',
      labels: rows.map((row) => row.name),
      series: [
        { name: 'Dự án đang chạy', values: rows.map((row) => row.running) },
        { name: 'Việc quá hạn', tone: 'bad', values: rows.map((row) => row.overdue) },
      ],
    });
  }
  blocks.push({
    type: 'table',
    title: 'Tổng hợp theo phòng ban',
    columns: [
      { key: 'name', label: 'Phòng ban', width: 30, wrap: true },
      { key: 'count', label: 'Số dự án', format: 'number', width: 9 },
      { key: 'running', label: 'Đang chạy', format: 'number', width: 9 },
      { key: 'completed', label: 'Hoàn thành', format: 'number', width: 10 },
      { key: 'items', label: 'Số việc', format: 'number', width: 9 },
      { key: 'overdue', label: 'Quá hạn', format: 'number', width: 9 },
      { key: 'people', label: 'Nhân sự tham gia', format: 'number', width: 11 },
      { key: 'progress', label: 'Tiến độ TB', format: 'percent', width: 18, bar: true },
      ...(showMoney ? [{ key: 'value', label: 'Giá trị hợp đồng (đ)', format: 'money' as const, width: 20 }] : []),
    ],
    rows: rows.map((row) => ({
      name: row.name,
      count: row.count,
      running: row.running,
      completed: row.completed,
      items: row.items,
      overdue: row.overdue > 0 ? { v: row.overdue, tone: 'bad' as const } : 0,
      people: row.people,
      progress: row.progress,
      value: row.valueKnown ? row.value : null,
    })),
    ...(rows.length > 0
      ? {
          totals: {
            name: 'Tổng',
            count: projects.length,
            running: rows.reduce((sum, row) => sum + row.running, 0),
            completed: rows.reduce((sum, row) => sum + row.completed, 0),
            items: itemsTotal,
            overdue: rows.reduce((sum, row) => sum + row.overdue, 0),
            people: new Set(ctx.data.members.map((member) => member.userId)).size,
            progress: projects.length > 0 ? Math.round(projects.filter((project) => project.status !== 'planning').reduce((sum, project) => sum + (project.status === 'completed' ? 100 : project.progressPercent), 0) / Math.max(1, projects.filter((project) => project.status !== 'planning').length)) : 0,
            value: rows.reduce((sum, row) => sum + row.value, 0),
          },
        }
      : {}),
    emptyText: 'Không có dự án nào trong phạm vi đã chọn.',
  });
  blocks.push({
    type: 'table',
    title: 'Danh sách dự án theo phòng ban',
    columns: [
      { key: 'unit', label: 'Phòng ban', width: 24, wrap: true },
      { key: 'code', label: 'Mã dự án', width: 15 },
      { key: 'name', label: 'Tên dự án', width: 40, wrap: true },
      { key: 'status', label: 'Trạng thái', width: 14, align: 'center' },
      { key: 'owner', label: 'Phụ trách', width: 20 },
      { key: 'end', label: 'Kết thúc', format: 'date', width: 12 },
      { key: 'overdue', label: 'Việc quá hạn', format: 'number', width: 10 },
      { key: 'progress', label: 'Tiến độ', format: 'percent', width: 18, bar: true },
    ],
    rows: rows.flatMap((row) =>
      (byUnit.get(row.unitId) ?? []).map((project) => ({
        unit: row.name,
        code: project.code,
        name: project.name,
        status: { v: projectStatusLabel(ctx, project.status), tone: projectTone(project.status) },
        owner: personName(ctx, project.ownerUserId),
        end: project.endDate,
        overdue: (statsMap.get(project.id)?.overdue ?? 0) > 0 ? { v: statsMap.get(project.id)?.overdue ?? 0, tone: 'bad' as const } : 0,
        progress: project.status === 'completed' ? 100 : project.progressPercent,
      })),
    ),
  });
  if (ctx.params.unitIds.length > 0) ctx.filters.push({ label: 'Phòng ban', value: ctx.params.unitIds.map((id) => unitName(ctx, id)).filter(Boolean).join(', ') });
  return documentOf(ctx, {
    title: 'Báo cáo dự án theo phòng ban',
    subtitle: `Tính đến ${dayText(today)}`,
    fileParts: ['BaoCaoTheoPhongBan', ctx.level === 'tenant' ? 'ToanCongTy' : 'PhamViQuanLy'],
    orientation: 'landscape',
    period: false,
    blocks,
  });
}

/* ------------------------------------------------------------------ 8. Ngân sách và chi phí dự án */

export function buildBudgetCost(ctx: ReportContext): ReportDocument {
  const visible = ctx.data.projects.filter((project) => ctx.moneyVisible(project.id));
  const hidden = ctx.data.projects.length - visible.length;
  if (hidden > 0) ctx.notices.push(`${hidden} dự án không có trong báo cáo vì bạn chưa có quyền xem tài chính của các dự án đó.`);

  const rows = visible
    .map((project) => {
      const inputs = ctx.data.finance.get(project.id);
      const figures = inputs ? moneyOf(inputs, null) : undefined;
      const budget = figures?.budget ?? null;
      const used = budget && figures ? percentOf(figures.actualCost, budget) : null;
      return { project, figures, budget, used };
    })
    .filter((row): row is typeof row & { figures: NonNullable<typeof row.figures> } => row.figures !== undefined)
    .sort((a, b) => Number(b.budget ?? 0) - Number(a.budget ?? 0) || a.project.code.localeCompare(b.project.code));

  const sum = (pick: (row: (typeof rows)[number]) => number) => rows.reduce((total, row) => total + pick(row), 0);
  const totalBudget = sum((row) => row.budget ?? 0);
  const withBudget = rows.filter((row) => row.budget);
  const overBudget = withBudget.filter((row) => row.figures.budget !== null && row.figures.forecastCost > row.figures.budget);
  const totalActual = sum((row) => row.figures.actualCost);
  const totalForecast = sum((row) => row.figures.forecastCost);
  const totalCommitted = sum((row) => row.figures.committed);
  const totalProfit = sum((row) => row.figures.profit ?? 0);
  const totalContract = sum((row) => row.figures.contractValue ?? 0);

  const blocks: ReportBlock[] = [
    {
      type: 'kpis',
      title: 'Tổng quan ngân sách và chi phí',
      items: [
        { label: 'Tổng ngân sách', value: totalBudget, format: 'money' },
        { label: 'Chi phí thực tế', value: totalActual, format: 'money', hint: totalBudget ? `${percentOf(totalActual, totalBudget)}% ngân sách` : undefined },
        { label: 'Chi phí dự kiến cả dự án', value: totalForecast, format: 'money' },
        { label: 'Ngân sách còn lại so với dự kiến', value: totalBudget - sum((row) => (row.budget ? row.figures.forecastCost : 0)), format: 'money', tone: totalBudget - sum((row) => (row.budget ? row.figures.forecastCost : 0)) < 0 ? 'bad' : 'good' },
        { label: 'Dự án vượt ngân sách', value: overBudget.length, format: 'number', tone: overBudget.length > 0 ? 'bad' : 'good', hint: `Trên ${withBudget.length} dự án có ngân sách` },
        { label: 'Lãi gộp ước tính', value: totalProfit, format: 'money', tone: totalProfit < 0 ? 'bad' : 'good', hint: totalContract ? `Biên ${percentOf(totalProfit, totalContract)}%` : undefined },
      ],
    },
  ];
  if (rows.length > 0) {
    const top = rows.slice(0, 10);
    blocks.push({
      type: 'chart',
      title: 'Ngân sách, chi phí thực tế và dự kiến (10 dự án có ngân sách lớn nhất)',
      kind: 'bar',
      format: 'money',
      labels: top.map((row) => row.project.code),
      series: [
        { name: 'Ngân sách', values: top.map((row) => row.budget ?? 0) },
        { name: 'Thực tế', values: top.map((row) => row.figures.actualCost) },
        { name: 'Dự kiến cả dự án', values: top.map((row) => row.figures.forecastCost) },
      ],
    });
  }
  blocks.push({
    type: 'table',
    title: 'Ngân sách và chi phí theo dự án',
    note: 'Chi phí thực tế là tổng chi đã ghi trên công việc của dự án (gồm phiếu chi đã duyệt). Chi phí dự kiến = thực tế + đã cam kết + dự toán còn lại của việc chưa đóng, hoặc số ghi đè tay nếu có. Chênh lệch = ngân sách trừ dự kiến (âm là vượt).',
    columns: [
      { key: 'code', label: 'Mã dự án', width: 15 },
      { key: 'name', label: 'Tên dự án', width: 34, wrap: true },
      { key: 'budget', label: 'Ngân sách (đ)', format: 'money', width: 17 },
      { key: 'committed', label: 'Đã cam kết (đ)', format: 'money', width: 17 },
      { key: 'actual', label: 'Thực tế (đ)', format: 'money', width: 17 },
      { key: 'forecast', label: 'Dự kiến cả dự án (đ)', format: 'money', width: 18 },
      { key: 'variance', label: 'Chênh lệch (đ)', format: 'money', width: 17 },
      { key: 'used', label: '% ngân sách đã chi', format: 'percent', width: 18, bar: true },
      { key: 'contract', label: 'Giá trị hợp đồng (đ)', format: 'money', width: 18 },
      { key: 'profit', label: 'Lãi gộp ước tính (đ)', format: 'money', width: 18 },
      { key: 'margin', label: 'Biên lãi (%)', format: 'percent', width: 10 },
    ],
    rows: rows.map((row) => ({
      code: row.project.code,
      name: row.project.name,
      budget: row.budget,
      committed: row.figures.committed,
      actual: row.figures.actualCost,
      forecast: { v: row.figures.forecastCost, tone: row.budget !== null && row.figures.forecastCost > row.budget ? ('bad' as const) : undefined },
      variance: row.budget === null ? null : { v: row.budget - row.figures.forecastCost, tone: row.budget - row.figures.forecastCost < 0 ? ('bad' as const) : ('good' as const) },
      used: row.used === null ? null : { v: row.used, tone: row.used >= 100 ? ('bad' as const) : row.used >= 90 ? ('warn' as const) : undefined },
      contract: row.figures.contractValue,
      profit: { v: row.figures.profit, tone: row.figures.profit !== null && row.figures.profit < 0 ? ('bad' as const) : undefined },
      margin: row.figures.margin,
    })),
    ...(rows.length > 0
      ? {
          totals: {
            code: 'Tổng',
            name: `${rows.length} dự án`,
            budget: totalBudget,
            committed: totalCommitted,
            actual: totalActual,
            forecast: totalForecast,
            variance: totalBudget - sum((row) => (row.budget ? row.figures.forecastCost : 0)),
            used: totalBudget ? percentOf(sum((row) => (row.budget ? row.figures.actualCost : 0)), totalBudget) : null,
            contract: totalContract,
            profit: totalProfit,
            margin: totalContract ? percentOf(totalProfit, totalContract) : null,
          },
        }
      : {}),
    emptyText: 'Không có dự án nào có số liệu tài chính trong phạm vi bạn được xem.',
  });

  const projects = new Map(ctx.data.projects.map((project) => [project.id, project]));
  const costly = ctx.data.items
    .filter((item) => ctx.moneyVisible(item.projectId) && item.itemType !== 'phase' && (item.actualCost > 0 || (item.estimatedCost ?? 0) > 0))
    .sort((a, b) => b.actualCost - a.actualCost || (b.estimatedCost ?? 0) - (a.estimatedCost ?? 0))
    .slice(0, 20);
  blocks.push({
    type: 'table',
    title: 'Công việc có chi phí lớn nhất',
    columns: [
      { key: 'project', label: 'Dự án', width: 15 },
      { key: 'title', label: 'Công việc', width: 46, wrap: true },
      { key: 'status', label: 'Trạng thái', width: 14, align: 'center' },
      { key: 'estimated', label: 'Dự toán (đ)', format: 'money', width: 17 },
      { key: 'actual', label: 'Thực tế (đ)', format: 'money', width: 17 },
      { key: 'diff', label: 'Chênh lệch (đ)', format: 'money', width: 17 },
    ],
    rows: costly.map((item) => ({
      project: projects.get(item.projectId)?.code ?? '',
      title: `${item.code} · ${item.title}`,
      status: { v: workItemStatusLabel(ctx, item.status), tone: workItemTone(item.status) },
      estimated: item.estimatedCost,
      actual: item.actualCost,
      diff: item.estimatedCost === null ? null : { v: item.estimatedCost - item.actualCost, tone: item.estimatedCost - item.actualCost < 0 ? ('bad' as const) : undefined },
    })),
    emptyText: 'Chưa có công việc nào ghi chi phí.',
  });
  void healthOf;
  void isClosed;
  return documentOf(ctx, {
    title: 'Ngân sách và chi phí dự án',
    subtitle: `Tính đến ${dayText(ctx.today)}`,
    fileParts: ['NganSachChiPhi', ctx.level === 'tenant' ? 'ToanCongTy' : 'PhamViQuanLy'],
    orientation: 'landscape',
    period: false,
    blocks,
  });
}
