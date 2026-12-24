import {
  customReportBlocks,
  REPORT_NO_GROUP,
  reportSections,
  type CustomReportDocument,
  type CustomReportParams,
  type ReportBlock,
  type ReportDocument,
  type ReportExportFormat,
  type ReportSection,
} from '@enterprise-platform/contracts-workspace';
import { timezoneOf, todayKey } from '../../domain/tenant-time.js';
import type { CustomReportService } from '../custom-report.service.js';
import type { DirectoryService } from '../directory.service.js';
import type { ReportQuery, ReportService } from '../report.service.js';
import type { WorkspaceActor } from '../workspace.application.js';
import type { WorkspaceLabelService } from '../workspace-label.service.js';
import type { WorkspaceStore } from '../workspace-store.port.js';
import type { ReportRenderers } from './report-center.port.js';
import { fileNameOf, scopeTextOfLevel } from './report-context.js';
import { exportReportFile, paperBlock, type ReportFile } from './report-file.js';
import { buildStandardReport } from './standard-report.js';

type WithHide<T> = T & { readonly hide?: string };

/** Trần số việc của mỗi danh sách trong tệp báo cáo chuẩn. */
const EXPORT_LIST_LIMIT = 5000;
/** Từ chừng này cột thì giấy xoay ngang. */
const LANDSCAPE_COLUMNS = 8;

const isPaper = (format: ReportExportFormat) => format === 'pdf' || format === 'docx';

/**
 * Xuất tệp cho hai loại báo cáo nằm ngoài Trung tâm báo cáo: báo cáo chuẩn (bảng điều khiển theo kỳ) và báo cáo riêng theo tenant. Số
 * liệu lấy từ chính `ReportService`, `CustomReportService` nên phạm vi, quyền xem như trên màn hình; phần xuất dùng chung với Trung tâm.
 */
export class ReportFileService {
  constructor(
    private readonly store: WorkspaceStore,
    private readonly reports: Pick<ReportService, 'bundle' | 'items' | 'levelOf'>,
    private readonly custom: Pick<CustomReportService, 'run'>,
    private readonly directory: Pick<DirectoryService, 'list'>,
    private readonly labels: Pick<WorkspaceLabelService, 'settings'>,
    private readonly renderers: ReportRenderers,
  ) {}

  /** Các phần, trường của báo cáo chuẩn để người dùng chọn. Không phụ thuộc số dòng nên chỉ đọc một dòng mỗi danh sách. */
  async standardSections(actor: WorkspaceActor, query: ReportQuery): Promise<{ readonly sections: readonly ReportSection[] }> {
    return { sections: reportSections((await this.standard(actor, query, 1)).blocks) };
  }

  async exportStandard(actor: WorkspaceActor, params: WithHide<ReportQuery>, format: string): Promise<ReportFile> {
    return exportReportFile({ store: this.store, renderers: this.renderers }, actor, { entityId: 'standard', format, params }, async (wanted) => {
      const document = await this.standard(actor, params, EXPORT_LIST_LIMIT);
      return isPaper(wanted) ? { ...document, blocks: document.blocks.map(paperBlock) } : document;
    });
  }

  async exportCustom(actor: WorkspaceActor, key: string, params: WithHide<CustomReportParams>, format: string): Promise<ReportFile> {
    return exportReportFile({ store: this.store, renderers: this.renderers }, actor, { entityId: `custom:${key}`, format, params }, async (wanted) => {
      const [source, level, directory] = await Promise.all([this.custom.run(actor, key, params), this.reports.levelOf(actor), this.directory.list(actor)]);
      const blocks = fileBlocks(source);
      return {
        key: `custom:${source.key}`,
        title: source.title,
        ...(source.subtitle ? { subtitle: source.subtitle } : {}),
        audience: 'manager',
        header: {
          ...companyOf(directory),
          scopeText: scopeTextOfLevel(level),
          filters: [],
          generatedBy: actor.displayName,
          generatedAt: source.generatedAt,
        },
        fileName: fileNameOf([source.title], todayKey(timezoneOf(actor.tenantId))),
        orientation: blocks.some((block) => block.type === 'table' && block.columns.length >= LANDSCAPE_COLUMNS) ? 'landscape' : 'portrait',
        blocks: isPaper(wanted) ? blocks.map(paperBlock) : blocks,
        notices: [],
        generatedAt: source.generatedAt,
      };
    });
  }

  private async standard(actor: WorkspaceActor, query: ReportQuery, listLimit: number): Promise<ReportDocument> {
    const [bundle, completed, created, directory, labels] = await Promise.all([
      this.reports.bundle(actor, query, { overdueLimit: listLimit }),
      this.reports.items(actor, { ...query, kind: 'completed' }, listLimit),
      this.reports.items(actor, { ...query, kind: 'created' }, listLimit),
      this.directory.list(actor),
      this.labels.settings(actor),
    ]);
    const names = new Map([...(directory.formerPeople ?? []), ...directory.people].map((person) => [person.userId, person.displayName]));
    const nameOf = (userId: string | undefined) => (userId ? (names.get(userId) ?? '') : '');
    const day = (iso: string) => todayKey(bundle.timezone, new Date(iso));

    const list = (value: string | undefined) => (value ?? '').split(',').map((part) => part.trim()).filter(Boolean);
    const groups = list(query.groups).map((group) => (group === REPORT_NO_GROUP ? 'Chưa phân nhóm' : group));
    const tagIds = list(query.tagIds);
    const tagNames = bundle.byTag.filter((tag) => tagIds.includes(tag.key)).map((tag) => tag.label);
    const [only] = bundle.projectProgress;
    const filters = [
      ...(list(query.projectIds).length > 0
        ? [{ label: 'Dự án', value: bundle.projectProgress.length === 1 && only ? `${only.projectCode} · ${only.projectName}` : `${bundle.scope.projectCount} dự án đã chọn` }]
        : []),
      ...(groups.length > 0 ? [{ label: 'Nhóm dự án', value: groups.join(', ') }] : []),
      ...(tagIds.length > 0 ? [{ label: 'Nhãn dự án', value: tagNames.join(', ') || `${tagIds.length} nhãn đã chọn` }] : []),
      ...(query.userId && bundle.userId ? [{ label: 'Người', value: nameOf(bundle.userId) || bundle.userId }] : []),
    ];

    return buildStandardReport({
      bundle,
      completed,
      created,
      overdueTruncated: bundle.overdue.length >= listLimit,
      header: {
        ...companyOf(directory),
        scopeText: `${scopeTextOfLevel(bundle.scope.level)} (${bundle.scope.projectCount} dự án)`,
        filters,
        generatedBy: actor.displayName,
      },
      labels: {
        workItem: new Map(labels.workItemStatuses.map((option) => [option.key, option.label])),
        project: new Map(labels.projectStatuses.map((option) => [option.key, option.label])),
        priority: new Map(labels.priorities.map((option) => [option.key, option.label])),
      },
      nameOf,
      from: day(bundle.from),
      to: day(bundle.to),
      today: day(bundle.generatedAt),
    });
  }
}

function companyOf(directory: Awaited<ReturnType<DirectoryService['list']>>): { readonly company?: string } {
  const company = (directory.orgNodes ?? []).find((node) => node.kind === 'unit' && !node.parentId)?.name;
  return company ? { company } : {};
}

/** Số liệu `screenOnly` không vào tệp, như bản Excel theo form mẫu. */
function fileBlocks(doc: CustomReportDocument): ReportBlock[] {
  return customReportBlocks(doc.blocks.filter((block) => !(block.type === 'kpis' && block.screenOnly)));
}
