import type {
  ReportBlock,
  ReportBundle,
  ReportCell,
  ReportDocument,
  ReportGroupRow,
  ReportHeader,
  ReportItemList,
} from '@enterprise-platform/contracts-workspace';
import { dayText, fileNameOf, percentOf, periodText, type ReportContext } from './report-context.js';
import { priorityTone, projectTone, workItemTone } from './report-metrics.js';

export interface StandardReportInput {
  readonly bundle: ReportBundle;
  readonly completed: ReportItemList;
  readonly created: ReportItemList;
  /** Bảng quá hạn đã chạm trần số dòng đọc từ CSDL. */
  readonly overdueTruncated: boolean;
  readonly header: Omit<ReportHeader, 'periodText' | 'generatedAt'>;
  readonly labels: ReportContext['labels'];
  readonly nameOf: (userId: string | undefined) => string;
  /** Ngày đầu, ngày cuối của kỳ và hôm nay, `YYYY-MM-DD` theo múi giờ tenant. */
  readonly from: string;
  readonly to: string;
  readonly today: string;
}

const signed = (value: number): string => (value > 0 ? `+${value}` : String(value));
const versus = (now: number, before: number): string => `Kỳ trước ${before} (${signed(now - before)})`;
const shortDay = (day: string): string => dayText(day).slice(0, 5);
/** Số cần chú ý: lớn hơn 0 thì tô đỏ. */
const alarm = (value: number): ReportCell => (value > 0 ? { v: value, tone: 'bad' } : value);

/** Thứ tự như Cài đặt nhãn; khoá không có trong cài đặt (nhãn đã xoá) xếp cuối. */
function inLabelOrder<T extends { readonly key: string }>(rows: readonly T[], labels: ReadonlyMap<string, string>): T[] {
  const order = [...labels.keys()];
  const rank = (key: string) => (order.includes(key) ? order.indexOf(key) : order.length);
  return [...rows].sort((a, b) => rank(a.key) - rank(b.key));
}

function groupBlock(title: string, first: string, rows: readonly ReportGroupRow[], emptyText: string): ReportBlock {
  return {
    type: 'table',
    title,
    columns: [
      { key: 'name', label: first, width: 30, wrap: true },
      { key: 'projects', label: 'Dự án', format: 'number', width: 9 },
      { key: 'percent', label: 'Tiến độ trung bình', format: 'percent', width: 18, bar: true },
      { key: 'total', label: 'Tổng việc', format: 'number', width: 10 },
      { key: 'closed', label: 'Đã đóng', format: 'number', width: 10 },
      { key: 'open', label: 'Đang mở', format: 'number', width: 10 },
      { key: 'overdue', label: 'Quá hạn', format: 'number', width: 10 },
      { key: 'completed', label: 'Xong trong kỳ', format: 'number', width: 11 },
    ],
    rows: rows.map((row) => ({
      name: row.label || row.key || 'Chưa phân nhóm',
      projects: row.projectCount,
      percent: row.progressPercent,
      total: row.totalItems,
      closed: row.closedItems,
      open: row.openItems,
      overdue: alarm(row.overdueItems),
      completed: row.completedInPeriod,
    })),
    emptyText,
  };
}

/**
 * Báo cáo chuẩn (bảng điều khiển theo kỳ) ở dạng tài liệu để xuất Excel, PDF, Word. Số liệu lấy nguyên từ `ReportBundle` đang hiện
 * trên màn hình; hai danh sách việc hoàn thành và tạo mới lấy cùng phạm vi, kỳ, bộ lọc.
 */
export function buildStandardReport(input: StandardReportInput): ReportDocument {
  const { bundle, labels, nameOf } = input;
  const { kpis, previous } = bundle;
  const statuses = inLabelOrder(bundle.statusBreakdown, labels.workItem);
  // Cài đặt xếp ưu tiên từ thấp lên cao; báo cáo để việc gấp lên đầu như màn hình.
  const priorities = inLabelOrder(bundle.priorityBreakdown, labels.priority).reverse();
  const status = (key: string): ReportCell => ({ v: labels.workItem.get(key) ?? key, tone: workItemTone(key) });

  const itemsBlock = (title: string, list: ReportItemList, emptyText: string): ReportBlock => ({
    type: 'table',
    title,
    note: list.truncated ? `Chỉ lấy ${list.items.length} việc. Thu hẹp kỳ hoặc bộ lọc để có đủ.` : undefined,
    columns: [
      { key: 'project', label: 'Dự án', width: 16 },
      { key: 'code', label: 'Mã', width: 11 },
      { key: 'title', label: 'Công việc', width: 40, wrap: true },
      { key: 'who', label: 'Người phụ trách', width: 20 },
      { key: 'status', label: 'Trạng thái', width: 14, align: 'center' },
      { key: 'priority', label: 'Ưu tiên', width: 15, align: 'center', paperOptional: true },
      { key: 'end', label: 'Hạn', format: 'date', width: 12 },
      { key: 'actualEnd', label: 'Kết thúc thực tế', format: 'date', width: 12 },
    ],
    rows: list.items.map((item) => ({
      project: item.projectCode,
      code: item.code,
      title: item.title,
      who: nameOf(item.assigneeUserId),
      status: status(item.status),
      priority: { v: labels.priority.get(item.priority) ?? item.priority, tone: priorityTone(item.priority) },
      end: item.plannedEnd?.slice(0, 10) ?? null,
      actualEnd: item.actualEnd?.slice(0, 10) ?? null,
    })),
    emptyText,
  });

  const blocks: ReportBlock[] = [
    {
      type: 'kpis',
      title: 'Chỉ số chính',
      items: [
        { label: 'Việc tạo mới', value: kpis.createdItems, format: 'number', hint: versus(kpis.createdItems, previous.createdItems) },
        { label: 'Hoàn thành', value: kpis.completedItems, format: 'number', hint: versus(kpis.completedItems, previous.completedItems) },
        {
          label: 'Tỉ lệ đúng hạn',
          value: kpis.completedItems > 0 ? percentOf(kpis.completedOnTime, kpis.completedItems) : '–',
          format: 'percent',
          hint: `${kpis.completedOnTime} đúng hạn, ${kpis.completedLate} trễ`,
        },
        { label: 'Giờ đã hoàn thành', value: kpis.completedHours, format: 'hours', hint: 'Theo giờ ước lượng' },
        { label: 'Đang mở', value: kpis.openItems, format: 'number', hint: 'Tính đến hôm nay' },
        { label: 'Quá hạn', value: kpis.overdueItems, format: 'number', hint: 'Tính đến hôm nay', tone: kpis.overdueItems > 0 ? 'bad' : 'good' },
      ],
    },
    {
      type: 'chart',
      title: 'Xu hướng',
      kind: 'bar',
      labels: bundle.trend.buckets.map((bucket) => shortDay(bucket.start)),
      series: [
        { name: 'Tạo mới', values: bundle.trend.buckets.map((bucket) => bucket.created), tone: 'info' },
        { name: 'Hoàn thành', values: bundle.trend.buckets.map((bucket) => bucket.completed), tone: 'good' },
        { name: 'Lỡ hạn', values: bundle.trend.buckets.map((bucket) => bucket.missedDeadline), tone: 'bad' },
      ],
    },
    {
      type: 'chart',
      title: 'Công việc theo trạng thái',
      kind: 'pie',
      labels: statuses.map((row) => labels.workItem.get(row.key) ?? row.key),
      series: [{ name: 'Số việc', values: statuses.map((row) => row.count), pointTones: statuses.map((row) => workItemTone(row.key)) }],
    },
    {
      type: 'chart',
      title: 'Việc đang mở theo độ ưu tiên',
      kind: 'hbar',
      labels: priorities.map((row) => labels.priority.get(row.key) ?? row.key),
      series: [{ name: 'Số việc', values: priorities.map((row) => row.count), pointTones: priorities.map((row) => priorityTone(row.key)) }],
    },
    {
      type: 'table',
      title: 'Hiệu suất theo người',
      columns: [
        { key: 'name', label: 'Người phụ trách', width: 24 },
        { key: 'completed', label: 'Hoàn thành', format: 'number', width: 11 },
        { key: 'onTime', label: 'Đúng hạn', format: 'number', width: 10 },
        { key: 'late', label: 'Trễ hạn', format: 'number', width: 10 },
        { key: 'rate', label: 'Tỉ lệ đúng hạn', format: 'percent', width: 12 },
        { key: 'daysLate', label: 'Trễ trung bình', format: 'days', width: 12 },
        { key: 'hours', label: 'Giờ đã xong', format: 'hours', width: 12 },
        { key: 'open', label: 'Đang mở', format: 'number', width: 10 },
        { key: 'overdue', label: 'Quá hạn', format: 'number', width: 10 },
      ],
      rows: bundle.performance.map((row) => ({
        name: nameOf(row.userId),
        completed: row.completedItems,
        onTime: row.completedOnTime,
        late: row.completedLate,
        rate: row.completedItems > 0 ? percentOf(row.completedOnTime, row.completedItems) : null,
        daysLate: row.averageDaysLate,
        hours: row.completedHours,
        open: row.openItems,
        overdue: alarm(row.overdueItems),
      })),
      emptyText: 'Chưa có ai có việc trong kỳ.',
    },
    groupBlock('Theo nhóm dự án', 'Nhóm dự án', bundle.byGroup, 'Chưa có dự án nào.'),
    groupBlock('Theo nhãn dự án', 'Nhãn', bundle.byTag, 'Chưa có dự án nào gắn nhãn.'),
    {
      type: 'table',
      title: 'Tiến độ dự án',
      columns: [
        { key: 'code', label: 'Mã dự án', width: 20 },
        { key: 'name', label: 'Tên dự án', width: 36, wrap: true },
        { key: 'status', label: 'Trạng thái', width: 14, align: 'center' },
        { key: 'percent', label: 'Tiến độ', format: 'percent', width: 18, bar: true },
        { key: 'total', label: 'Tổng việc', format: 'number', width: 10 },
        { key: 'closed', label: 'Đã đóng', format: 'number', width: 10 },
        { key: 'overdue', label: 'Quá hạn', format: 'number', width: 10 },
        { key: 'start', label: 'Bắt đầu', format: 'date', width: 12 },
        { key: 'end', label: 'Kết thúc', format: 'date', width: 12 },
      ],
      rows: bundle.projectProgress.map((row) => ({
        code: row.projectCode,
        name: row.projectName,
        status: { v: labels.project.get(row.status) ?? row.status, tone: projectTone(row.status) },
        percent: row.progressPercent,
        total: row.totalItems,
        closed: row.closedItems,
        overdue: alarm(row.overdueItems),
        start: row.startDate?.slice(0, 10) ?? null,
        end: row.endDate?.slice(0, 10) ?? null,
      })),
      emptyText: 'Chưa có dự án nào.',
    },
    {
      type: 'table',
      title: 'Tải công việc',
      columns: [
        { key: 'name', label: 'Người phụ trách', width: 26 },
        { key: 'open', label: 'Việc đang mở', format: 'number', width: 13 },
        { key: 'overdue', label: 'Quá hạn', format: 'number', width: 10 },
        { key: 'dueThisWeek', label: 'Đến hạn trong tuần', format: 'number', width: 14 },
        { key: 'hours', label: 'Giờ ước lượng', format: 'hours', width: 13 },
      ],
      rows: bundle.workload.map((row) => ({
        name: nameOf(row.userId),
        open: row.openItems,
        overdue: alarm(row.overdueItems),
        dueThisWeek: row.dueThisWeek,
        hours: row.estimatedHours,
      })),
      emptyText: 'Không có việc nào đang mở.',
    },
    itemsBlock('Việc hoàn thành trong kỳ', input.completed, 'Không có việc nào hoàn thành trong kỳ.'),
    itemsBlock('Việc tạo mới trong kỳ', input.created, 'Không có việc nào được tạo trong kỳ.'),
    {
      type: 'table',
      title: 'Công việc quá hạn',
      note: input.overdueTruncated ? `Chỉ lấy ${bundle.overdue.length} việc. Thu hẹp bộ lọc để có đủ.` : undefined,
      columns: [
        { key: 'project', label: 'Dự án', width: 16 },
        { key: 'code', label: 'Mã', width: 11 },
        { key: 'title', label: 'Công việc', width: 40, wrap: true },
        { key: 'who', label: 'Người phụ trách', width: 20 },
        { key: 'status', label: 'Trạng thái', width: 14, align: 'center' },
        { key: 'end', label: 'Hạn', format: 'date', width: 12 },
        { key: 'late', label: 'Trễ', format: 'days', width: 10 },
      ],
      rows: bundle.overdue.map((row) => ({
        project: row.projectCode,
        code: row.code,
        title: row.title,
        who: nameOf(row.assigneeUserId),
        status: status(row.status),
        end: row.plannedEnd.slice(0, 10),
        late: { v: row.daysLate, tone: 'bad' },
      })),
      emptyText: 'Không có việc nào quá hạn.',
    },
  ];
  // Server chỉ gửi `finance` cho người được xem tiền: vắng thì không có phần này.
  if (bundle.finance) {
    blocks.push({
      type: 'kpis',
      title: 'Tài chính tổng hợp',
      items: [
        { label: 'Số dự án', value: bundle.finance.projectCount, format: 'number' },
        { label: 'Giá trị hợp đồng', value: bundle.finance.contractValue, format: 'money', hint: 'Không chuyển cho người không được xem tài chính' },
      ],
    });
  }

  return {
    key: 'standard',
    title: 'Báo cáo công việc theo kỳ',
    audience: 'manager',
    header: { ...input.header, periodText: periodText(input.from, input.to), generatedAt: bundle.generatedAt },
    fileName: fileNameOf(['BaoCaoChuan', `${input.from}_${input.to}`.replace(/-/g, '')], input.today),
    orientation: 'portrait',
    blocks,
    notices: [],
    generatedAt: bundle.generatedAt,
  };
}
