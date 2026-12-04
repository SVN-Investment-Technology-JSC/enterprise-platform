import { REPORT_NO_GROUP, type CustomReportDocument } from '@enterprise-platform/contracts-workspace';
import type { ProjectChatReportRow } from '../workspace-store.port.js';
import type { CustomReportContext, CustomReportProvider } from './custom-report.provider.js';

/** Số dòng tối đa của một lần xuất; nhiều hơn thì cắt và báo để người dùng thu hẹp bộ lọc. */
export const SAVINA_REPORT_MAX_ROWS = 5000;

/** Trần độ dài một ô của Excel là 32.767 ký tự. */
const MAX_CELL = 32_000;

const FALLBACK_STATUS: Readonly<Record<string, string>> = {
  planning: 'Đang lập kế hoạch',
  active: 'Đang thực hiện',
  on_hold: 'Tạm dừng',
  completed: 'Hoàn thành',
  cancelled: 'Đã huỷ',
};

const csv = (value: string | undefined): string[] =>
  (value ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);

/** `dd/mm/yyyy HH:mm` theo múi giờ của tenant. */
export function formatReportDateTime(iso: string, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date(iso));
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  return `${get('day')}/${get('month')}/${get('year')} ${get('hour')}:${get('minute')}`;
}

const dayText = (day: string) => {
  const [y, m, d] = day.split('-');
  return y && m && d ? `${d}/${m}/${y}` : day;
};

function contentOf(row: ProjectChatReportRow): string {
  const text = row.body.replace(/\r\n/g, '\n').trim();
  const value = text || (row.hasAttachment ? '(Tệp đính kèm)' : '');
  return value.length > MAX_CELL ? `${value.slice(0, MAX_CELL)}…` : value;
}

/**
 * Báo cáo dự án của Savina, theo form báo cáo mẫu của công ty (cột như bảng 1Office cũ, bỏ "Dòng tiền", thêm "Giá trị hợp
 * đồng"). Nguồn là các tin nhắn trong kênh **"Chung của dự án"**: mỗi tin là một dòng, kèm thông tin dự án; "Ngày báo cáo" là
 * ngày nhắn tin và cũng là điều kiện lọc kỳ.
 *
 * Bộ lọc: kỳ (theo ngày nhắn), dự án, phân loại dự án, trạng thái dự án, nhân viên báo cáo (người nhắn) và hộp tick "mỗi dự án
 * chỉ lấy tin mới nhất" (ra đúng dạng một dòng một dự án như file mẫu). Phạm vi dự án là cùng hàng rào với báo cáo chuẩn.
 */
export const savinaProjectReport: CustomReportProvider = {
  key: 'savina-du-an',
  name: 'Báo cáo Savina',
  description:
    'Báo cáo dự án của Savina: nội dung trao đổi chung của dự án, theo kỳ, phân loại và trạng thái; xuất Excel theo form mẫu.',
  filters: ['project', 'projectType', 'projectStatus', 'person', 'latestOnly'],
  // Form mẫu có cả dự án "Huỷ": cho chọn trạng thái Huỷ ở bộ lọc.
  includeCancelled: true,

  async run(context, params): Promise<CustomReportDocument> {
    const statuses = csv(params.statuses);
    const latestOnly = params.latest === '1';
    const found = await context.store.report.projectChatMessages(context.actor.tenantId, {
      projectIds: context.projectIds,
      timezone: context.timezone,
      fromDay: context.fromDay,
      toDay: context.toDay,
      statuses,
      ...(context.userId ? { senderUserId: context.userId } : {}),
      limit: SAVINA_REPORT_MAX_ROWS + 1,
      latestOnly,
    });
    const truncated = found.length > SAVINA_REPORT_MAX_ROWS;
    const rows = truncated ? found.slice(0, SAVINA_REPORT_MAX_ROWS) : found;

    const statusLabel = (status: string) => context.projectStatusLabels.get(status) ?? FALLBACK_STATUS[status] ?? status;
    const personName = (userId: string | null) => (userId ? (context.people.get(userId) ?? '') : '');
    const groups = csv(params.groups).map((group) => (group === REPORT_NO_GROUP ? 'Chưa phân loại' : group));

    const conditions = [
      `Ngày báo cáo: ${dayText(context.fromDay)} – ${dayText(context.toDay)}`,
      ...(groups.length > 0 ? [`Phân loại: ${groups.join(', ')}`] : []),
      ...(statuses.length > 0 ? [`Trạng thái: ${statuses.map(statusLabel).join(', ')}`] : []),
      ...(latestOnly ? ['Mỗi dự án chỉ lấy báo cáo mới nhất trong kỳ'] : []),
    ];
    const projectCount = new Set(rows.map((row) => row.projectId)).size;
    const reporterCount = new Set(rows.map((row) => row.senderUserId).filter(Boolean)).size;

    return {
      key: savinaProjectReport.key,
      title: savinaProjectReport.name,
      subtitle: conditions.join(' · '),
      generatedAt: new Date().toISOString(),
      blocks: [
        {
          type: 'kpis',
          screenOnly: true,
          items: [
            { label: 'Số báo cáo', value: String(rows.length) },
            { label: 'Số dự án có báo cáo', value: String(projectCount) },
            { label: 'Số nhân viên báo cáo', value: String(reporterCount) },
          ],
        },
        {
          type: 'table',
          title: 'Báo cáo dự án',
          note: truncated
            ? `Chỉ hiện ${SAVINA_REPORT_MAX_ROWS.toLocaleString('vi-VN')} dòng đầu. Thu hẹp kỳ hoặc bộ lọc để xem đủ.`
            : undefined,
          columns: [
            { key: 'name', label: 'Tên dự án', width: 46, wrap: true },
            { key: 'code', label: 'Mã dự án', width: 16 },
            { key: 'status', label: 'Trạng thái', width: 16 },
            { key: 'creator', label: 'Người tạo', width: 22 },
            { key: 'group', label: 'Phân loại dự án', width: 24, wrap: true },
            { key: 'value', label: 'Giá trị hợp đồng', format: 'money', align: 'right', width: 18 },
            { key: 'reporter', label: 'Nhân viên báo cáo', width: 22 },
            { key: 'reportedAt', label: 'Ngày báo cáo', width: 17 },
            { key: 'content', label: 'Nội dung báo cáo', width: 70, wrap: true },
            { key: 'unit', label: 'Phòng ban phụ trách', width: 26, wrap: true },
          ],
          rows: rows.map((row) => rowOf(row, context, { statusLabel, personName })),
        },
      ],
    };
  },
};

function rowOf(
  row: ProjectChatReportRow,
  context: CustomReportContext,
  names: { statusLabel: (status: string) => string; personName: (userId: string | null) => string },
) {
  return {
    name: row.projectName,
    code: row.projectCode,
    status: names.statusLabel(row.projectStatus),
    creator: names.personName(row.projectCreatedBy),
    group: row.projectType,
    value: row.contractValue,
    reporter: names.personName(row.senderUserId),
    reportedAt: formatReportDateTime(row.createdAt, context.timezone),
    content: contentOf(row),
    unit: row.projectOrgUnitId ? (context.orgUnits.get(row.projectOrgUnitId) ?? '') : '',
  };
}
