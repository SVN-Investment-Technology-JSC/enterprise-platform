import {
  omitReportFields,
  parseHiddenFields,
  REPORT_CENTER_VIEWERS,
  REPORT_EXPORT_FORMATS,
  REPORT_GRANULARITIES,
  type ReportAudience,
  type ReportCenterCatalog,
  type ReportCenterCatalogItem,
  type ReportCenterKey,
  type ReportCenterParams,
  type ReportCenterSetting,
  type ReportCenterSettingsView,
  type ReportCenterViewers,
  type ReportDocument,
  type ReportExportFormat,
  type SaveReportCenterSettingsRequest,
} from '@enterprise-platform/contracts-workspace';
import type { FinanceInputs } from '../../domain/finance.rules.js';
import { ReportForbiddenError, ReportTimeoutError, WorkspaceValidationError } from '../../domain/workspace.error.js';
import type { DirectoryService } from '../directory.service.js';
import { seesAllProjects } from '../project.service.js';
import type { ReportService } from '../report.service.js';
import type { WorkspaceActor } from '../workspace.application.js';
import type { WorkspaceLabelService } from '../workspace-label.service.js';
import type { WorkspaceStore } from '../workspace-store.port.js';
import { buildByDepartment, buildBudgetCost, buildMemberProgress, buildOverdueUpcoming } from './builders-manager.js';
import { buildPortfolio, buildProjectHealth, buildRevenueCollection, buildStaffing } from './builders-executive.js';
import { buildProjectDetail } from './builders-project.js';
import { buildMyProgressLog, buildMyTasks, buildMyWorkload } from './builders-staff.js';
import { allCatalogItems, catalogItem, isReportKey } from './report-catalog.js';
import { recordWorkspaceAudit } from '../workspace-audit.js';
import type {
  Day,
  ExtrasResult,
  ProjectExtrasReader,
  ProjectMaterialIssue,
  ProjectVoucherSummary,
  RcProject,
  ReportCenterStore,
  ReportRenderers,
} from './report-center.port.js';
import type { ParsedParams, ReportContext, ReportData, ReportPerson } from './report-context.js';
import { addDays } from './report-metrics.js';

/** Khoá cài đặt trong `workspace_settings`. */
export const REPORT_CENTER_SETTINGS_KEY = 'report_center';

/** Trần thời gian dựng một báo cáo (nặng hơn báo cáo màn hình vì có phần đọc module khác). */
const BUILD_TIMEOUT_SECONDS = 25;
const MAX_RANGE_DAYS = 800;
const PROGRESS_LOG_LIMIT = 2000;
const RELATED_LIMIT = 200;
const ACTIVITY_LIMIT = 30;

type Builder = (ctx: ReportContext) => ReportDocument;

export const REPORT_BUILDERS: Readonly<Record<ReportCenterKey, Builder>> = {
  'my-tasks': buildMyTasks,
  'my-progress-log': buildMyProgressLog,
  'my-workload': buildMyWorkload,
  'project-detail': buildProjectDetail,
  'member-progress': buildMemberProgress,
  'overdue-upcoming': buildOverdueUpcoming,
  'by-department': buildByDepartment,
  'budget-cost': buildBudgetCost,
  portfolio: buildPortfolio,
  'project-health': buildProjectHealth,
  'revenue-collection': buildRevenueCollection,
  staffing: buildStaffing,
};

/** Báo cáo cần đọc phần dữ liệu nào (chỉ nạp thứ cần, nhất là phần gọi module khác). */
interface Needs {
  readonly items?: 'all' | 'mine';
  readonly members?: boolean;
  readonly progress?: boolean;
  readonly contracts?: boolean;
  readonly finance?: boolean;
  readonly vouchers?: boolean;
  readonly issues?: boolean;
  readonly documents?: boolean;
  readonly procedureRefs?: boolean;
  readonly related?: boolean;
  readonly activity?: boolean;
  readonly standalone?: boolean;
}

const NEEDS: Readonly<Record<ReportCenterKey, Needs>> = {
  'my-tasks': { items: 'mine', standalone: true },
  'my-progress-log': { progress: true },
  'my-workload': { items: 'mine', standalone: true },
  'project-detail': { items: 'all', members: true, contracts: true, finance: true, vouchers: true, issues: true, documents: true, procedureRefs: true, related: true, activity: true },
  'member-progress': { items: 'all' },
  'overdue-upcoming': { items: 'all' },
  'by-department': { items: 'all', members: true },
  'budget-cost': { items: 'all', finance: true },
  portfolio: { items: 'all', finance: true, vouchers: true },
  'project-health': { items: 'all', finance: true },
  'revenue-collection': { contracts: true, vouchers: true },
  staffing: { items: 'all', members: true },
};

const canEditSettings = (actor: WorkspaceActor) => actor.canManage || actor.isTenantAdmin;

const csv = (value: string | undefined): string[] => [...new Set((value ?? '').split(',').map((part) => part.trim()).filter(Boolean))];
const DAY = /^\d{4}-\d{2}-\d{2}$/;

function parseDay(value: string | undefined, label: string): Day | undefined {
  if (value === undefined || value === '') return undefined;
  if (!DAY.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) throw new WorkspaceValidationError(`${label} phải có dạng YYYY-MM-DD.`);
  return value;
}

/**
 * Trung tâm báo cáo: thư viện báo cáo dựng sẵn dùng chung cho mọi tenant. Ba lớp quyền, đều ở server:
 * 1. nhóm đối tượng của báo cáo (nhân viên / quản lý / lãnh đạo) theo vai trò người gọi;
 * 2. cài đặt của tenant (bật/tắt, chỉ quản trị xem);
 * 3. phạm vi dữ liệu: CÙNG hàng rào với báo cáo chuẩn (`ReportService.customScope`); số tiền theo luật tài chính dự án (chỉ dự án
 *    người xem là chủ nhiệm/quản lý, hoặc quản trị; `workspace.report.all` KHÔNG kéo theo quyền xem tiền).
 */
export class ReportCenterService {
  constructor(
    private readonly store: WorkspaceStore,
    private readonly data: ReportCenterStore,
    private readonly reports: Pick<ReportService, 'customScope' | 'levelOf'>,
    private readonly directory: Pick<DirectoryService, 'list'>,
    private readonly labels: Pick<WorkspaceLabelService, 'settings'>,
    private readonly renderers: ReportRenderers,
    private readonly extras?: ProjectExtrasReader,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /* ------------------------------------------------------------------ danh mục và cài đặt */

  async catalog(actor: WorkspaceActor): Promise<ReportCenterCatalog> {
    const access = await this.access(actor);
    const settings = await this.savedSettings(actor.tenantId);
    const items = allCatalogItems().filter((item) => this.permitted(actor, item, access, settings.get(item.key)));
    const canSeeMoney = actor.isTenantAdmin || (actor.canReadFinance !== false && (seesAllProjects(actor) || access.level !== 'self'));
    return { items, canSeeMoney, canExport: actor.isTenantAdmin || actor.canExportReports !== false };
  }

  async settings(actor: WorkspaceActor): Promise<ReportCenterSettingsView> {
    const saved = await this.savedSettings(actor.tenantId);
    return {
      catalog: allCatalogItems().map(({ key, name, description, audience }) => ({ key, name, description, audience })),
      settings: allCatalogItems().map((item) => saved.get(item.key) ?? { key: item.key, enabled: true, viewers: 'default' }),
      canEdit: canEditSettings(actor),
    };
  }

  async saveSettings(actor: WorkspaceActor, input: SaveReportCenterSettingsRequest): Promise<ReportCenterSettingsView> {
    if (!canEditSettings(actor)) throw new ReportForbiddenError('Chỉ quản trị mới đổi được cài đặt Trung tâm báo cáo.');
    const next: ReportCenterSetting[] = [];
    for (const raw of Array.isArray(input?.settings) ? input.settings : []) {
      const key = String(raw?.key ?? '');
      if (!isReportKey(key)) throw new WorkspaceValidationError(`Báo cáo "${key}" không có trong thư viện.`);
      if (next.some((setting) => setting.key === key)) continue;
      next.push({ key, enabled: raw.enabled !== false, viewers: cleanViewers(raw.viewers) });
    }
    await this.store.settings.set(actor.tenantId, REPORT_CENTER_SETTINGS_KEY, { reports: next }, actor.userId);
    return this.settings(actor);
  }

  /* ------------------------------------------------------------------ chạy và xuất */

  async run(actor: WorkspaceActor, rawKey: string, params: ReportCenterParams, accessToken?: string): Promise<ReportDocument> {
    return this.compose(actor, rawKey, params, accessToken, ITEM_LIST_LIMITS.screen);
  }

  private async compose(actor: WorkspaceActor, rawKey: string, params: ReportCenterParams, accessToken: string | undefined, itemListLimit: number): Promise<ReportDocument> {
    const key = await this.authorize(actor, rawKey);
    const context = await this.withTimeout(this.build(actor, key, params, accessToken, itemListLimit));
    return REPORT_BUILDERS[key](context);
  }

  async export(
    actor: WorkspaceActor,
    rawKey: string,
    params: ReportCenterParams,
    rawFormat: string,
    accessToken?: string,
  ): Promise<{ readonly body: Buffer; readonly contentType: string; readonly fileName: string }> {
    // Xuất tệp là quyền riêng với xem trên màn hình (`workspace.report.export`); cờ vắng (lời gọi nội bộ, test) không chặn.
    if (!actor.isTenantAdmin && actor.canExportReports === false) {
      throw new ReportForbiddenError('Bạn không có quyền xuất tệp báo cáo.');
    }
    const format = REPORT_EXPORT_FORMATS.find((candidate) => candidate === rawFormat);
    if (!format) throw new WorkspaceValidationError('Định dạng xuất phải là xlsx, pdf, docx hoặc csv.');
    const document = omitReportFields(await this.compose(actor, rawKey, params, accessToken, ITEM_LIST_LIMITS[format]), parseHiddenFields(params.hide));
    if (document.blocks.length === 0) throw new WorkspaceValidationError('Hãy chọn ít nhất một nội dung để xuất.');
    const body = await this.renderers[format](document);
    await recordWorkspaceAudit(this.store, actor.tenantId, {
      actorUserId: actor.userId,
      action: 'report.export',
      entityType: 'report',
      entityId: rawKey,
      summary: { format, params },
    });
    return { body, contentType: CONTENT_TYPES[format], fileName: `${safeFileName(document.fileName)}.${format}` };
  }

  /* ------------------------------------------------------------------ nội bộ */

  private async access(actor: WorkspaceActor) {
    return { level: await this.reports.levelOf(actor) };
  }

  /** Báo cáo này có nằm trong tầm của người gọi: nhóm đối tượng, cài đặt tenant. */
  private permitted(
    actor: WorkspaceActor,
    item: ReportCenterCatalogItem,
    access: { readonly level: 'self' | 'managed' | 'tenant' },
    setting: ReportCenterSetting | undefined,
  ): boolean {
    if (setting?.enabled === false) return false;
    if (setting?.viewers === 'admins' && !canEditSettings(actor)) return false;
    return audienceAllowed(actor, item.audience, access.level);
  }

  private async authorize(actor: WorkspaceActor, rawKey: string): Promise<ReportCenterKey> {
    if (!isReportKey(rawKey)) throw new WorkspaceValidationError('Báo cáo này không có trong Trung tâm báo cáo.');
    const item = catalogItem(rawKey);
    const [access, settings] = await Promise.all([this.access(actor), this.savedSettings(actor.tenantId)]);
    if (!this.permitted(actor, item, access, settings.get(rawKey))) {
      // Không nói báo cáo có hay không: người không được xem coi như báo cáo không tồn tại với họ.
      throw new ReportForbiddenError();
    }
    return rawKey;
  }

  private async savedSettings(tenantId: string): Promise<Map<ReportCenterKey, ReportCenterSetting>> {
    const value = (await this.store.settings.get(tenantId, REPORT_CENTER_SETTINGS_KEY)) as { reports?: unknown } | undefined;
    const map = new Map<ReportCenterKey, ReportCenterSetting>();
    if (Array.isArray(value?.reports)) {
      for (const raw of value.reports as Partial<ReportCenterSetting>[]) {
        const key = String(raw?.key ?? '');
        if (isReportKey(key)) map.set(key, { key, enabled: raw.enabled !== false, viewers: cleanViewers(raw.viewers) });
      }
    }
    return map;
  }

  private parse(key: ReportCenterKey, raw: ReportCenterParams, today: Day): { params: ParsedParams; from: Day; to: Day; hasPeriod: boolean } {
    const from = parseDay(raw.from, 'Từ ngày');
    const to = parseDay(raw.to, 'Đến ngày');
    if (from && to && to < from) throw new WorkspaceValidationError('Đến ngày phải sau hoặc bằng Từ ngày.');
    if (from && to && (Date.parse(to) - Date.parse(from)) / 86_400_000 > MAX_RANGE_DAYS) {
      throw new WorkspaceValidationError(`Kỳ báo cáo tối đa ${MAX_RANGE_DAYS} ngày.`);
    }
    const granularity = (REPORT_GRANULARITIES as readonly string[]).includes(raw.granularity ?? '') ? (raw.granularity as ParsedParams['granularity']) : 'month';
    const projectId = raw.projectId?.trim() || undefined;
    const userId = raw.userId?.trim() || undefined;
    const params: ParsedParams = {
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
      ...(projectId ? { projectId } : {}),
      projectIds: csv(raw.projectIds),
      unitIds: csv(raw.unitIds),
      ...(userId ? { userId } : {}),
      statuses: csv(raw.statuses),
      taskStatuses: csv(raw.taskStatuses),
      groups: csv(raw.groups),
      customerIds: csv(raw.customerIds),
      granularity,
    };
    if (key === 'project-detail' && !projectId) throw new WorkspaceValidationError('Hãy chọn dự án cần báo cáo.');
    // Kỳ mặc định: các báo cáo theo kỳ lấy tháng này (doanh thu: năm nay); báo cáo theo thời điểm không dùng kỳ.
    const month = { from: `${today.slice(0, 7)}-01`, to: `${today.slice(0, 7)}-${String(new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 0)).getUTCDate()).padStart(2, '0')}` };
    const year = { from: `${today.slice(0, 4)}-01-01`, to: `${today.slice(0, 4)}-12-31` };
    const fallback = key === 'revenue-collection' ? year : month;
    const hasPeriod = from !== undefined || to !== undefined;
    return { params, from: from ?? (to ? addDays(to, -30) : fallback.from), to: to ?? (from ? addDays(from, 30) : fallback.to), hasPeriod };
  }

  private async build(actor: WorkspaceActor, key: ReportCenterKey, raw: ReportCenterParams, accessToken: string | undefined, itemListLimit: number): Promise<ReportContext> {
    const item = catalogItem(key);
    const needs = NEEDS[key];
    const todayNow = this.now();
    // Kiểm tham số bắt buộc trước khi chạm CSDL.
    if (key === 'project-detail' && !raw.projectId?.trim()) throw new WorkspaceValidationError('Hãy chọn dự án cần báo cáo.');
    const scope = await this.reports.customScope(actor, {
      ...(key === 'project-detail' ? { projectIds: raw.projectId } : { projectIds: raw.projectIds }),
      ...(raw.groups ? { groups: raw.groups } : {}),
    });
    const { params, from, to, hasPeriod } = this.parse(key, raw, scope.today);

    const [directory, labelSettings] = await Promise.all([this.directory.list(actor), this.labels.settings(actor)]);
    const people = new Map<string, ReportPerson>();
    for (const person of directory.people) {
      people.set(person.userId, {
        name: person.displayName,
        unitNames: person.unitNames,
        ...(person.positionName ? { positionName: person.positionName } : {}),
        ...(person.orgNodeIds ? { orgNodeIds: person.orgNodeIds } : {}),
      });
    }
    for (const former of directory.formerPeople ?? []) if (!people.has(former.userId)) people.set(former.userId, { name: former.displayName, unitNames: [] });
    const nodes = directory.orgNodes ?? [];
    const orgUnits = new Map(nodes.filter((node) => node.kind === 'unit').map((node) => [node.id, node.name]));
    const company = nodes.find((node) => node.kind === 'unit' && !node.parentId)?.name;
    const unitSet = expandUnits(params.unitIds, nodes);

    // Dự án: lọc thêm theo trạng thái, phòng ban, khách hàng (sau hàng rào phạm vi, chỉ thu hẹp).
    const loaded = await this.data.projects(actor.tenantId, scope.projectIds);
    const filtered = loaded.filter(
      (project) =>
        (params.statuses.length === 0 || params.statuses.includes(project.status)) &&
        (unitSet.size === 0 || (project.orgUnitId !== null && unitSet.has(project.orgUnitId))) &&
        (params.customerIds.length === 0 || (project.customerId !== null && params.customerIds.includes(project.customerId))),
    );
    const projectIds = filtered.map((project) => project.id);
    const visibleMoney = await this.moneyVisibility(actor, projectIds);
    // Tiền không rời khỏi tầng này nếu người xem không được xem: gỡ giá trị hợp đồng và ngân sách của dự án không có quyền.
    const projects: RcProject[] = filtered.map((project) => (visibleMoney.has(project.id) ? project : { ...project, contractValue: null, budget: null }));

    const notices: string[] = [];
    const data = await this.load(actor, needs, { projectIds, visibleMoney, from, to, hasPeriod, timezone: scope.timezone, accessToken, notices });

    const filters: { label: string; value: string }[] = [];
    if (params.statuses.length > 0) filters.push({ label: 'Trạng thái dự án', value: params.statuses.map((status) => labelSettings.projectStatuses.find((option) => option.key === status)?.label ?? status).join(', ') });
    if (params.groups.length > 0) filters.push({ label: 'Phân loại dự án', value: params.groups.map((group) => (group === '__none__' ? 'Chưa phân loại' : group)).join(', ') });
    if (params.projectIds.length > 0 && key !== 'project-detail') filters.push({ label: 'Dự án', value: `${projects.length} dự án đã chọn` });
    if (params.unitIds.length > 0) filters.push({ label: 'Phòng ban', value: params.unitIds.map((id) => orgUnits.get(id) ?? id).join(', ') });
    if (params.customerIds.length > 0) filters.push({ label: 'Khách hàng', value: `${params.customerIds.length} khách hàng đã chọn` });

    return {
      key,
      audience: item.audience,
      tz: scope.timezone,
      today: scope.today,
      from,
      to,
      hasPeriod,
      params,
      level: scope.level,
      userId: actor.userId,
      userName: actor.displayName,
      ...(company ? { company } : {}),
      generatedAt: todayNow.toISOString(),
      people,
      orgUnits,
      unitSet,
      labels: {
        workItem: new Map(labelSettings.workItemStatuses.map((option) => [option.key, option.label])),
        project: new Map(labelSettings.projectStatuses.map((option) => [option.key, option.label])),
        priority: new Map(labelSettings.priorities.map((option) => [option.key, option.label])),
      },
      data: { ...data, projects },
      moneyVisible: (projectId) => visibleMoney.has(projectId),
      notices,
      itemListLimit,
      filters,
    };
  }

  private async load(
    actor: WorkspaceActor,
    needs: Needs,
    input: {
      readonly projectIds: readonly string[];
      readonly visibleMoney: ReadonlySet<string>;
      readonly from: Day;
      readonly to: Day;
      readonly hasPeriod: boolean;
      readonly timezone: string;
      readonly accessToken: string | undefined;
      readonly notices: string[];
    },
  ): Promise<Omit<ReportData, 'projects'>> {
    const tenantId = actor.tenantId;
    const { projectIds } = input;
    const moneyIds = projectIds.filter((id) => input.visibleMoney.has(id));
    const viewer = input.accessToken ? { tenantId, userId: actor.userId, accessToken: input.accessToken } : undefined;

    const [items, members, progress, contracts, finance, vouchers, issues, documents, procedureRefs, related, activity, standalone] = await Promise.all([
      needs.items ? this.data.workItems(tenantId, projectIds, needs.items === 'mine' ? actor.userId : undefined) : Promise.resolve({ rows: [], truncated: false }),
      needs.members ? this.data.members(tenantId, projectIds) : Promise.resolve([]),
      needs.progress
        ? this.data.progressReports(tenantId, { projectIds, fromDay: input.from, toDay: input.to, timezone: input.timezone, userId: actor.userId, limit: PROGRESS_LOG_LIMIT })
        : Promise.resolve({ rows: [], truncated: false }),
      needs.contracts ? this.data.contracts(tenantId, moneyIds) : Promise.resolve([]),
      // Tài chính: chỉ truy vấn cho dự án người xem được xem tiền; số tiền không rời CSDL nếu không ai được xem.
      needs.finance && moneyIds.length > 0 ? this.store.finance.inputs(tenantId, moneyIds) : Promise.resolve(new Map<string, FinanceInputs>()),
      needs.vouchers && moneyIds.length > 0
        ? viewer
          ? this.extras?.vouchers(viewer, moneyIds) ?? Promise.resolve<ExtrasResult<ProjectVoucherSummary>>({ byProject: new Map(), failure: 'unavailable' })
          : Promise.resolve<ExtrasResult<ProjectVoucherSummary>>({ byProject: new Map(), failure: 'forbidden' })
        : Promise.resolve(undefined),
      needs.issues
        ? viewer
          ? this.extras?.materialIssues(viewer, projectIds) ?? Promise.resolve<ExtrasResult<readonly ProjectMaterialIssue[]>>({ byProject: new Map(), failure: 'unavailable' })
          : Promise.resolve<ExtrasResult<readonly ProjectMaterialIssue[]>>({ byProject: new Map(), failure: 'forbidden' })
        : Promise.resolve(undefined),
      needs.documents ? this.data.documentStats(tenantId, projectIds) : Promise.resolve([]),
      needs.procedureRefs ? this.data.procedureRefs(tenantId, projectIds, RELATED_LIMIT) : Promise.resolve({ rows: [], truncated: false }),
      needs.related ? this.data.relatedObjects(tenantId, projectIds, RELATED_LIMIT) : Promise.resolve({ rows: [], truncated: false }),
      needs.activity ? this.data.activity(tenantId, projectIds, ACTIVITY_LIMIT) : Promise.resolve([]),
      needs.standalone ? this.data.standaloneTasks(tenantId, actor.userId) : Promise.resolve([]),
    ]);
    if (items.truncated) input.notices.push('Dữ liệu quá lớn nên báo cáo chỉ tính trên phần đầu của danh sách công việc; hãy thu hẹp theo dự án.');
    return {
      items: items.rows,
      itemsTruncated: items.truncated,
      members,
      progress: progress.rows,
      progressTruncated: progress.truncated,
      contracts,
      finance,
      ...(vouchers ? { vouchers } : {}),
      ...(issues ? { issues } : {}),
      documents,
      procedureRefs: procedureRefs.rows,
      relatedObjects: related.rows,
      activity,
      standalone,
    };
  }

  /**
   * Dự án người xem được xem số tiền (cùng luật `FinanceService.listWithContractValue`): tenant chặn `workspace.finance.read`
   * thì không dự án nào; quản trị tenant / quản trị dự án mọi dự án; còn lại chỉ dự án mình là chủ nhiệm hoặc quản lý.
   * `workspace.report.all` KHÔNG kéo theo quyền xem tiền.
   */
  private async moneyVisibility(actor: WorkspaceActor, projectIds: readonly string[]): Promise<ReadonlySet<string>> {
    if (projectIds.length === 0) return new Set();
    if (!actor.isTenantAdmin && actor.canReadFinance === false) return new Set();
    if (seesAllProjects(actor)) return new Set(projectIds);
    const managed = new Set(await this.store.report.scopedProjectIds(actor.tenantId, { level: 'managed', userId: actor.userId }));
    return new Set(projectIds.filter((id) => managed.has(id)));
  }

  private async withTimeout<T>(work: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const guard = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new ReportTimeoutError(BUILD_TIMEOUT_SECONDS)), BUILD_TIMEOUT_SECONDS * 1000);
    });
    try {
      return await Promise.race([work, guard]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}

/** Nhóm đối tượng nào dùng được báo cáo theo vai trò của người gọi (mặc định, trước khi tenant giới hạn thêm). */
export function audienceAllowed(actor: WorkspaceActor, audience: ReportAudience, level: 'self' | 'managed' | 'tenant'): boolean {
  switch (audience) {
    case 'staff':
      return true;
    case 'manager':
      return level !== 'self';
    case 'executive':
      return actor.isTenantAdmin || actor.canViewAllReports === true || seesAllProjects(actor);
  }
}

/** Phòng ban đã chọn cộng mọi đơn vị con của chúng. */
function expandUnits(selected: readonly string[], nodes: readonly { id: string; parentId?: string; kind: string }[]): Set<string> {
  const result = new Set(selected);
  if (result.size === 0) return result;
  const children = new Map<string, string[]>();
  for (const node of nodes) {
    if (node.parentId) children.set(node.parentId, [...(children.get(node.parentId) ?? []), node.id]);
  }
  const queue = [...selected];
  while (queue.length > 0) {
    const id = queue.pop() as string;
    for (const child of children.get(id) ?? []) {
      if (!result.has(child)) {
        result.add(child);
        queue.push(child);
      }
    }
  }
  return result;
}

function cleanViewers(value: unknown): ReportCenterViewers {
  return (REPORT_CENTER_VIEWERS as readonly unknown[]).includes(value) ? (value as ReportCenterViewers) : 'default';
}

/** Danh sách công việc: màn hình gọn, bản giấy vài trang, tệp để lọc và tính tiếp thì đủ dòng. */
const ITEM_LIST_LIMITS: Readonly<Record<ReportExportFormat | 'screen', number>> = { screen: 40, pdf: 100, docx: 100, xlsx: Infinity, csv: Infinity };

const CONTENT_TYPES: Readonly<Record<ReportExportFormat, string>> = {
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  csv: 'text/csv; charset=utf-8',
};

/** Tên tệp chỉ gồm chữ không dấu, số, gạch dưới, gạch ngang, chấm. */
export function safeFileName(name: string): string {
  const cleaned = name.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').replace(/[^A-Za-z0-9._-]+/g, '');
  return cleaned.slice(0, 120) || 'BaoCao';
}
