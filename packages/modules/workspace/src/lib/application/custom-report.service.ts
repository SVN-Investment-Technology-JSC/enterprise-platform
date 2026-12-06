import {
  CUSTOM_REPORT_AUDIENCES,
  type CustomReportAudience,
  type CustomReportDocument,
  type CustomReportListItem,
  type CustomReportParams,
  type CustomReportSetting,
  type CustomReportSettingsView,
  type SaveCustomReportSettingsRequest,
} from '@enterprise-platform/contracts-workspace';
import { ProjectForbiddenError, WorkspaceValidationError } from '../domain/workspace.error.js';
import type { DirectoryService } from './directory.service.js';
import type { CustomReportProvider } from './custom-reports/custom-report.provider.js';
import { CUSTOM_REPORT_PROVIDERS } from './custom-reports/registry.js';
import type { ReportService } from './report.service.js';
import type { WorkspaceActor } from './workspace.application.js';
import type { WorkspaceLabelService } from './workspace-label.service.js';
import type { WorkspaceStore } from './workspace-store.port.js';

/** Khoá trong `workspace_settings` của danh sách báo cáo riêng đã bật. */
export const CUSTOM_REPORTS_KEY = 'custom_reports';

const canEdit = (actor: WorkspaceActor) => actor.canManage || actor.isTenantAdmin;

/**
 * Báo cáo riêng theo tenant. Ba lớp, mỗi lớp một người quyết:
 * 1. `available` — báo cáo nào ĐƯỢC PHÉP dùng với tenant này: do bên vận hành đặt (tài liệu `docs/workspace-custom-reports.md`),
 *    tenant không tự sửa được. Nhờ vậy tên báo cáo của công ty này không lộ sang công ty khác (danh mục trong Cài đặt cũng
 *    chỉ liệt kê phần `available`).
 * 2. `reports` — trong số được phép, tenant BẬT báo cáo nào và ai xem: quản trị tenant chỉnh trong Cài đặt.
 * 3. Nội dung từng báo cáo là code (provider).
 * Server là nơi quyết định: báo cáo chưa bật hoặc người gọi không thuộc đối tượng xem thì như không tồn tại (404), không
 * chỉ ẩn trên giao diện. Dữ liệu trong báo cáo luôn qua cùng hàng rào phạm vi với báo cáo chuẩn (`ReportService.customScope`).
 */
export class CustomReportService {
  constructor(
    private readonly store: WorkspaceStore,
    private readonly reports: ReportService,
    private readonly directory: Pick<DirectoryService, 'list'>,
    private readonly labels: Pick<WorkspaceLabelService, 'settings'>,
    private readonly providers: readonly CustomReportProvider[] = CUSTOM_REPORT_PROVIDERS,
  ) {}

  /** Báo cáo riêng người gọi được xem (được phép với tenant, đã bật và đủ quyền). */
  async list(actor: WorkspaceActor): Promise<readonly CustomReportListItem[]> {
    const { settings } = await this.saved(actor.tenantId);
    return (await this.availableProviders(actor.tenantId))
      .filter((provider) => this.visible(actor, settings.get(provider.key)))
      .map(({ key, name, description, filters, periodLabel, defaultStatus }) => ({
        key,
        name,
        description,
        filters: filters ?? [],
        ...(periodLabel ? { periodLabel } : {}),
        ...(defaultStatus ? { defaultStatus } : {}),
      }));
  }

  async run(actor: WorkspaceActor, key: string, params: CustomReportParams): Promise<CustomReportDocument> {
    const provider = (await this.availableProviders(actor.tenantId)).find((candidate) => candidate.key === key);
    const setting = (await this.saved(actor.tenantId)).settings.get(key);
    if (!provider || !this.visible(actor, setting)) {
      throw new WorkspaceValidationError('Báo cáo này không có hoặc chưa được bật cho công ty của bạn.');
    }
    const scope = await this.reports.customScope(actor, params, { includeCancelled: provider.includeCancelled === true });
    const [directory, labels] = await Promise.all([this.directory.list(actor), this.labels.settings(actor)]);
    return provider.run(
      {
        actor,
        store: this.store,
        ...scope,
        people: new Map([...directory.people, ...(directory.formerPeople ?? [])].map((person) => [person.userId, person.displayName])),
        orgUnits: new Map((directory.orgNodes ?? []).filter((node) => node.kind === 'unit').map((node) => [node.id, node.name])),
        projectStatusLabels: new Map(labels.projectStatuses.map((status) => [status.key, status.label])),
      },
      params,
    );
  }

  async settings(actor: WorkspaceActor): Promise<CustomReportSettingsView> {
    const { settings } = await this.saved(actor.tenantId);
    const providers = await this.availableProviders(actor.tenantId);
    return {
      catalog: providers.map(({ key, name, description, filters }) => ({ key, name, description, ...(filters ? { filters } : {}) })),
      settings: providers.map((provider) => settings.get(provider.key) ?? { key: provider.key, enabled: false, audience: 'everyone' }),
      canEdit: canEdit(actor),
    };
  }

  async save(actor: WorkspaceActor, input: SaveCustomReportSettingsRequest): Promise<CustomReportSettingsView> {
    if (!canEdit(actor)) throw new ProjectForbiddenError();
    const stored = await this.saved(actor.tenantId);
    const known = new Set((await this.availableProviders(actor.tenantId)).map((provider) => provider.key));
    const next: CustomReportSetting[] = [];
    for (const raw of Array.isArray(input?.settings) ? input.settings : []) {
      const key = String(raw?.key ?? '');
      if (!known.has(key)) throw new WorkspaceValidationError(`Báo cáo "${key}" không có hoặc chưa được cấp cho công ty của bạn.`);
      if (next.some((setting) => setting.key === key)) continue;
      next.push({ key, enabled: raw.enabled === true, audience: cleanAudience(raw.audience) });
    }
    // `available` do bên vận hành đặt: quản trị tenant lưu cài đặt không được làm mất hay thêm phần này.
    await this.store.settings.set(actor.tenantId, CUSTOM_REPORTS_KEY, { available: [...stored.available], reports: next }, actor.userId);
    return this.settings(actor);
  }

  private visible(actor: WorkspaceActor, setting: CustomReportSetting | undefined): boolean {
    if (!setting?.enabled) return false;
    return setting.audience === 'everyone' || canEdit(actor);
  }

  /** Nhà cung cấp mà tenant được phép dùng (theo `available`), giữ thứ tự đăng ký trong code. */
  private async availableProviders(tenantId: string): Promise<readonly CustomReportProvider[]> {
    const { available } = await this.saved(tenantId);
    return this.providers.filter((provider) => available.has(provider.key));
  }

  /** Cài đặt đã lưu: phần được phép và phần bật/tắt theo `key`. Dữ liệu hỏng hay thiếu thì coi như không có gì. */
  private async saved(tenantId: string): Promise<{ available: Set<string>; settings: Map<string, CustomReportSetting> }> {
    const value = (await this.store.settings.get(tenantId, CUSTOM_REPORTS_KEY)) as
      | { available?: unknown; reports?: unknown }
      | undefined;
    const available = new Set<string>(
      Array.isArray(value?.available) ? (value.available as unknown[]).map((key) => String(key)) : [],
    );
    const settings = new Map<string, CustomReportSetting>();
    if (Array.isArray(value?.reports)) {
      for (const raw of value.reports as readonly Partial<CustomReportSetting>[]) {
        const key = String(raw?.key ?? '');
        if (key) settings.set(key, { key, enabled: raw.enabled === true, audience: cleanAudience(raw.audience) });
      }
    }
    return { available, settings };
  }
}

function cleanAudience(value: unknown): CustomReportAudience {
  return (CUSTOM_REPORT_AUDIENCES as readonly unknown[]).includes(value) ? (value as CustomReportAudience) : 'everyone';
}
