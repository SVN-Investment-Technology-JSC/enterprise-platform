import { REPORT_NO_GROUP, type CustomReportDocument } from '@enterprise-platform/contracts-workspace';
import { seesAllProjects } from '../project.service.js';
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

/** Người xem thấy phần nào của công ty: ghi vào dòng điều kiện để tệp Excel cho biết nó là báo cáo toàn bộ hay một phần. */
const SCOPE_TEXT: Readonly<Record<CustomReportContext['level'], string>> = {
  tenant: 'Phạm vi: toàn bộ dự án',
  managed: 'Phạm vi: dự án do người xuất quản lý',
  self: 'Phạm vi: dự án người xuất tham gia, chỉ tin của chính họ',
};

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const validDay = (value: string | undefined) => (value && DAY.test(value) ? value : undefined);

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
 * đồng"). Nguồn là các tin nhắn trong kênh **"Chung của dự án"**.
 *
 * LOGIC: gốc là TẬP DỰ ÁN — toàn bộ dự án từ trước đến giờ trong phạm vi người xem, lọc theo trạng thái (mặc định "đang chạy"),
 * phân loại, dự án và (tuỳ chọn) kỳ thời gian thực hiện của dự án. Với mỗi dự án lấy các tin nhắn có NGÀY NHẮN nằm trong kỳ báo
 * cáo; mỗi tin là một dòng kèm thông tin dự án. Dự án không có tin trong kỳ vẫn hiện, một dòng, ô nội dung để trống (thấy ngay dự
 * án chưa báo cáo). Lọc theo nhân viên thì chỉ lấy tin của người đó và chỉ dự án có tin của họ. Hộp tick "mỗi dự án chỉ lấy báo cáo
 * mới nhất" ra đúng dạng một dòng một dự án như file mẫu.
 *
 * Hai thanh kỳ khác nhau: kỳ chính (`from`/`to`) = ngày nhắn tin; kỳ thứ hai (`projectFrom`/`projectTo`) = thời gian thực hiện của dự án.
 */
export const savinaProjectReport: CustomReportProvider = {
  key: 'savina-du-an',
  name: 'Báo cáo Savina',
  description:
    'Báo cáo dự án của Savina: nội dung trao đổi chung của dự án, theo kỳ, phân loại và trạng thái; xuất Excel theo form mẫu.',
  filters: ['project', 'projectPeriod', 'projectType', 'projectStatus', 'person', 'latestOnly'],
  periodLabel: 'Ngày nhắn tin báo cáo',
  // Mặc định lấy dự án đang chạy; chọn "Mọi trạng thái" để xem cả dự án đã xong, tạm dừng, huỷ.
  defaultStatus: 'active',
  // Form mẫu có cả dự án "Huỷ": cho chọn trạng thái Huỷ ở bộ lọc.
  includeCancelled: true,

  async run(context, params): Promise<CustomReportDocument> {
    const statuses = csv(params.statuses);
    const latestOnly = params.latest === '1';
    const projectFromDay = validDay(params.projectFrom);
    const projectToDay = validDay(params.projectTo);
    const found = await context.store.report.projectChatMessages(context.actor.tenantId, {
      projectIds: context.projectIds,
      timezone: context.timezone,
      fromDay: context.fromDay,
      toDay: context.toDay,
      statuses,
      ...(projectFromDay ? { projectFromDay } : {}),
      ...(projectToDay ? { projectToDay } : {}),
      ...(context.userId ? { senderUserId: context.userId } : {}),
      limit: SAVINA_REPORT_MAX_ROWS + 1,
      latestOnly,
    });
    const truncated = found.length > SAVINA_REPORT_MAX_ROWS;
    const rows = truncated ? found.slice(0, SAVINA_REPORT_MAX_ROWS) : found;
    const valueVisible = await contractValueVisibility(context);
    const showValue = valueVisible === 'all' || rows.some((row) => valueVisible.has(row.projectId));

    const statusLabel = (status: string) => context.projectStatusLabels.get(status) ?? FALLBACK_STATUS[status] ?? status;
    const personName = (userId: string | null) => (userId ? (context.people.get(userId) ?? '') : '');
    const groups = csv(params.groups).map((group) => (group === REPORT_NO_GROUP ? 'Chưa phân loại' : group));

    const conditions = [
      SCOPE_TEXT[context.level],
      `Ngày nhắn tin báo cáo: ${dayText(context.fromDay)} – ${dayText(context.toDay)}`,
      ...(projectFromDay || projectToDay
        ? [`Dự án thực hiện trong kỳ: ${projectFromDay ? dayText(projectFromDay) : '…'} – ${projectToDay ? dayText(projectToDay) : '…'}`]
        : []),
      ...(groups.length > 0 ? [`Phân loại: ${groups.join(', ')}`] : []),
      ...(statuses.length > 0 ? [`Trạng thái dự án: ${statuses.map(statusLabel).join(', ')}`] : []),
      ...(latestOnly ? ['Mỗi dự án chỉ lấy báo cáo mới nhất trong kỳ'] : []),
    ];
    const projectCount = new Set(rows.map((row) => row.projectId)).size;
    const reported = rows.filter((row) => row.messageId !== null);
    const reportedProjectCount = new Set(reported.map((row) => row.projectId)).size;
    const reporterCount = new Set(reported.map((row) => row.senderUserId).filter(Boolean)).size;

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
            { label: 'Số dự án', value: String(projectCount) },
            { label: 'Dự án có báo cáo trong kỳ', value: String(reportedProjectCount) },
            {
              label: 'Dự án chưa báo cáo trong kỳ',
              value: String(projectCount - reportedProjectCount),
              tone: projectCount - reportedProjectCount > 0 ? 'warn' : 'good',
            },
            { label: 'Số tin báo cáo', value: String(reported.length) },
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
            { key: 'code', label: 'Mã dự án', width: 16, paperMinWidth: 60 },
            { key: 'status', label: 'Trạng thái', width: 16 },
            { key: 'creator', label: 'Người tạo', width: 22 },
            { key: 'group', label: 'Phân loại dự án', width: 24, wrap: true },
            // Người không được xem tài chính của dự án nào trong bảng thì không có cột này (cả trên màn lẫn Excel).
            ...(showValue ? [{ key: 'value', label: 'Giá trị hợp đồng', format: 'money', align: 'right', width: 18 } as const] : []),
            { key: 'reporter', label: 'Nhân viên báo cáo', width: 22 },
            { key: 'reportedAt', label: 'Ngày báo cáo', width: 17 },
            { key: 'content', label: 'Nội dung báo cáo', width: 70, wrap: true },
            { key: 'unit', label: 'Phòng ban phụ trách', width: 26, wrap: true },
          ],
          rows: rows.map((row) => rowOf(row, context, { statusLabel, personName }, valueVisible)),
        },
      ],
    };
  },
};

function rowOf(
  row: ProjectChatReportRow,
  context: CustomReportContext,
  names: { statusLabel: (status: string) => string; personName: (userId: string | null) => string },
  valueVisible: 'all' | ReadonlySet<string>,
) {
  return {
    name: row.projectName,
    code: row.projectCode,
    status: names.statusLabel(row.projectStatus),
    creator: names.personName(row.projectCreatedBy),
    group: row.projectType,
    value: valueVisible === 'all' || valueVisible.has(row.projectId) ? row.contractValue : null,
    reporter: names.personName(row.senderUserId),
    reportedAt: row.createdAt ? formatReportDateTime(row.createdAt, context.timezone) : '',
    content: contentOf(row),
    unit: row.projectOrgUnitId ? (context.orgUnits.get(row.projectOrgUnitId) ?? '') : '',
  };
}

/**
 * Giá trị hợp đồng là số tài chính, theo đúng luật của danh sách dự án (`FinanceService.listWithContractValue`): tenant chặn
 * `workspace.finance.read` thì không thấy gì; quản trị tenant / quản trị dự án thấy mọi dự án; còn lại chỉ dự án mình là chủ nhiệm
 * hoặc quản lý. Quyền xem báo cáo toàn bộ dự án (`workspace.report.all`) KHÔNG kéo theo quyền xem tiền.
 */
async function contractValueVisibility(context: CustomReportContext): Promise<'all' | ReadonlySet<string>> {
  const { actor } = context;
  if (!actor.isTenantAdmin && actor.canReadFinance === false) return new Set();
  if (seesAllProjects(actor)) return 'all';
  const managed = await context.store.report.scopedProjectIds(actor.tenantId, { level: 'managed', userId: actor.userId });
  return new Set(managed);
}
