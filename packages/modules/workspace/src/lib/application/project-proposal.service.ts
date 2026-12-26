import {
  PROJECT_PROPOSAL_ERRORS,
  PROJECT_PROPOSAL_LIMITS,
  WORKSPACE_CODE_MAX_LENGTH,
  isValidDateOnly,
  type CreateProjectFromProposalRequest,
  type ProjectCreatedResponse,
  type ProjectFromProposalResponse,
  type ProjectProposal,
  type ProjectProposalErrorCode,
  type ProjectProposalSource,
  type ProposalContractInput,
  type ProposalContractResult,
  buildProposalProjectName,
  formatProposalValue,
  type ProjectProposalSettings,
  type ProjectProposalSettingsResponse,
} from '@enterprise-platform/contracts-workspace';
import {
  normalizeProposalSettings,
  PROJECT_PROPOSAL_SETTINGS_KEY,
  readProposalSettingsBody,
} from '../domain/project-proposal-settings.js';
import {
  arrangeProposal,
  crmContractToText,
  extractJson,
  flattenProposalTree,
  groundingKey,
  normalizeContractText,
  parseProposal,
  ProposalOutputError,
  validateProposalItems,
  type ParsedProposal,
} from '../domain/project-proposal.rules.js';
import {
  ContractCodeConflictError,
  CustomerNotFoundError,
  WorkspaceActionForbiddenError,
  WorkspaceError,
  WorkspaceValidationError,
} from '../domain/workspace.error.js';
import type { ContractService } from './contract.service.js';
import type { CrmCustomerLinkService } from './crm-customer-link.service.js';
import {
  PROJECT_PROPOSAL_MAX_TOKENS,
  PROJECT_PROPOSAL_TEMPERATURE,
  projectProposalSchema,
  projectProposalSystemPrompt,
  projectProposalUserMessage,
} from './project-proposal.prompt.js';
import type {
  ContractTextReader,
  CrmContractRecord,
  CrmContractSource,
  CrmViewer,
  ProposalModel,
} from './project-proposal.port.js';
import type { ProjectService } from './project.service.js';
import type { RelatedObjectService } from './related-object.service.js';
import type { WorkItemService } from './work-item.service.js';
import type { WorkspaceActor } from './workspace.application.js';
import type { WorkspaceStore } from './workspace-store.port.js';

/** Loại đối tượng liên quan của hợp đồng Kinh doanh (`crm` công bố qua `/v1/linkable`). */
export const CRM_CONTRACT_KIND = 'crm.contract';
const CRM_ACTIVE_STATUS = 'ACTIVE';

const ERROR_STATUS: Readonly<Record<ProjectProposalErrorCode, number>> = {
  CONTRACT_SCANNED_UNSUPPORTED: 422,
  CONTRACT_FORMAT_UNSUPPORTED: 415,
  CONTRACT_TOO_LARGE: 413,
  CONTRACT_TOO_LONG: 413,
  CONTRACT_EMPTY: 422,
  CONTRACT_DOCUMENT_MISMATCH: 422,
  CRM_CONTRACT_NOT_ACTIVE: 409,
  CRM_UNAVAILABLE: 503,
  AI_DISABLED: 503,
  AI_BUSY: 429,
  AI_UNAVAILABLE: 503,
  AI_INVALID_OUTPUT: 502,
};

export function proposalError(code: ProjectProposalErrorCode): WorkspaceError {
  return new WorkspaceError(code, PROJECT_PROPOSAL_ERRORS[code], ERROR_STATUS[code]);
}

/** Lỗi của cổng (bộ đọc tệp, mô hình) mang `code` thuộc bộ mã lỗi thì đổi thành `WorkspaceError`; lỗi khác ném tiếp. */
function asProposalError(error: unknown): unknown {
  if (error instanceof WorkspaceError) return error;
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && code in ERROR_STATUS) return proposalError(code as ProjectProposalErrorCode);
  return error;
}

export interface ProposalFileInput {
  readonly buffer: Uint8Array;
  readonly fileName: string;
}

export interface ProposeInput {
  readonly file?: ProposalFileInput;
  readonly crmContractId?: string;
  readonly crmDocumentId?: string;
}

/**
 * "Tạo dự án từ hợp đồng".
 *
 * - `propose`: đọc hợp đồng (tệp tải lên, tệp ở Kinh doanh, hoặc dữ liệu hợp đồng Kinh doanh), gọi mô hình, trả BẢN NHÁP.
 *   Không ghi gì, không lưu tệp, không ghi nội dung hợp đồng ra log.
 * - `createFromProposal`: kiểm hết (cây, quyền, phần hợp đồng) rồi mới tạo dự án, cây công việc và gắn hợp đồng, qua đúng
 *   các service tạo tay (quyền, mã, nhật ký như thường). Công việc lỗi chỉ đếm vào `failed`; gắn hợp đồng lỗi trả
 *   `contract.status = 'failed'`; dự án đã tạo không bị mất.
 */
export class ProjectProposalService {
  constructor(
    private readonly deps: {
      readonly store: WorkspaceStore;
      readonly projects: ProjectService;
      readonly workItems: WorkItemService;
      readonly contracts: ContractService;
      readonly related: RelatedObjectService;
      readonly reader: ContractTextReader;
      readonly model?: ProposalModel;
      readonly crm?: CrmContractSource;
      readonly crmCustomers?: CrmCustomerLinkService;
      /**
       * Tên pháp lý của doanh nghiệp dùng hệ thống (biến `PROJECT_PROPOSAL_OWN_COMPANIES`): chỉ là mặc định khi tenant
       * chưa lưu tên doanh nghiệp trong Cài đặt.
       */
      readonly ownCompanies?: readonly string[];
    },
  ) {}

  /** Cài đặt "Tạo dự án từ hợp đồng" (Cài đặt của Không gian làm việc): ai dùng Workspace cũng đọc được. */
  async getSettings(actor: WorkspaceActor): Promise<ProjectProposalSettingsResponse> {
    const raw = await this.deps.store.settings.get(actor.tenantId, PROJECT_PROPOSAL_SETTINGS_KEY);
    return {
      settings: normalizeProposalSettings(raw, this.deps.ownCompanies),
      saved: raw !== null && raw !== undefined,
      canEdit: canEditProposalSettings(actor),
    };
  }

  /** Lưu cả cài đặt (quản trị Workspace hoặc quản trị tenant). Sai thì báo lỗi, không lưu một phần. */
  async saveSettings(actor: WorkspaceActor, body: unknown): Promise<ProjectProposalSettingsResponse> {
    if (!canEditProposalSettings(actor)) throw new WorkspaceError('PROJECT_FORBIDDEN', 'Bạn không có quyền sửa cài đặt tạo dự án từ hợp đồng.', 403);
    const settings = readProposalSettingsBody(body);
    await this.deps.store.settings.set(actor.tenantId, PROJECT_PROPOSAL_SETTINGS_KEY, settings, actor.userId);
    return { settings, saved: true, canEdit: true };
  }

  private async loadSettings(tenantId: string): Promise<ProjectProposalSettings> {
    return normalizeProposalSettings(await this.deps.store.settings.get(tenantId, PROJECT_PROPOSAL_SETTINGS_KEY), this.deps.ownCompanies);
  }

  /** Tính năng bật (đã cấu hình mô hình). Giao diện ẩn nút khi tắt; máy chủ vẫn chặn. */
  get enabled(): boolean {
    return this.deps.model !== undefined;
  }

  async propose(actor: WorkspaceActor, accessToken: string | undefined, input: ProposeInput): Promise<ProjectProposal> {
    requireCreateProjects(actor);
    const model = this.deps.model;
    if (!model) throw proposalError('AI_DISABLED');
    const crmContractId = input.crmContractId?.trim() || undefined;
    const crmDocumentId = input.crmDocumentId?.trim() || undefined;
    if (!input.file && !crmContractId) throw proposalError('CONTRACT_EMPTY');
    if (crmDocumentId && !crmContractId) throw new WorkspaceValidationError('Chọn hợp đồng Kinh doanh của tệp.');
    if (crmDocumentId && input.file) throw new WorkspaceValidationError('Chỉ chọn một tệp hợp đồng.');
    if (input.file && input.file.buffer.byteLength > PROJECT_PROPOSAL_LIMITS.maxFileBytes) throw proposalError('CONTRACT_TOO_LARGE');

    if (!model.tryAcquire()) throw proposalError('AI_BUSY');
    try {
      let crmContract: CrmContractRecord | undefined;
      let file = input.file;
      if (crmContractId) {
        const viewer = this.viewer(actor, accessToken);
        crmContract = await this.activeCrmContract(viewer, crmContractId);
        if (crmDocumentId) {
          const content = await this.crmSource().documentContent(viewer, crmDocumentId, PROJECT_PROPOSAL_LIMITS.maxFileBytes);
          if (content.entityType !== 'contract' || content.entityId.toLowerCase() !== crmContract.id.toLowerCase()) {
            throw proposalError('CONTRACT_DOCUMENT_MISMATCH');
          }
          file = { buffer: content.body, fileName: content.fileName };
        }
      }

      let format: ProjectProposalSource['format'];
      const parts: string[] = [];
      if (file) {
        const extracted = await this.deps.reader.extract(file.buffer, file.fileName).catch((error: unknown) => {
          throw asProposalError(error);
        });
        format = extracted.format;
        parts.push(normalizeContractText(extracted.markdown));
      }
      if (crmContract) parts.push(crmContractToText(crmContract.facts));
      const contractText = parts.join('\n\n');
      if (!contractText.trim()) throw proposalError('CONTRACT_EMPTY');
      if (contractText.length > PROJECT_PROPOSAL_LIMITS.maxTextChars) throw proposalError('CONTRACT_TOO_LONG');

      const settings = await this.loadSettings(actor.tenantId);
      const projectGroups = settings.suggestProjectGroup
        ? (await this.deps.store.projectGroup.list(actor.tenantId)).map((group) => group.name)
        : [];
      const parsed = await this.ask(model, contractText, settings, projectGroups);
      const source: ProjectProposalSource = {
        kind: crmContract ? 'crm' : 'upload',
        ...(file ? { fileName: file.fileName } : {}),
        ...(format ? { format } : {}),
        chars: contractText.length,
        ...(crmContract ? { crmContractId: crmContract.id, crmContractCode: crmContract.code } : {}),
        ...(crmDocumentId ? { crmDocumentId } : {}),
      };
      return this.finish(actor, parsed, source, crmContract, settings, projectGroups);
    } finally {
      model.release();
    }
  }

  async createFromProposal(
    actor: WorkspaceActor,
    accessToken: string | undefined,
    body: CreateProjectFromProposalRequest,
  ): Promise<ProjectFromProposalResponse> {
    requireCreateProjects(actor);
    if (!body || typeof body !== 'object' || !body.project || typeof body.project !== 'object') {
      throw new WorkspaceValidationError('Thiếu thông tin dự án.');
    }
    // Kiểm hết trước khi ghi: cây việc và phần hợp đồng sai thì không để lại dự án dở dang.
    const items = validateProposalItems(body.items);
    const checked = await this.checkContract(actor, accessToken, body.contract);
    const contract = checked.input;

    const { crmCustomerId, initialTasks: _ignored, ...projectInput } = body.project as typeof body.project & {
      readonly initialTasks?: unknown;
    };
    let customerId = projectInput.customerId?.trim() || undefined;
    if (!customerId && crmCustomerId && this.deps.crmCustomers) {
      customerId = (await this.deps.crmCustomers.link(actor, crmCustomerId)).id;
    }
    if (contract.mode === 'create') {
      if (!customerId) throw new WorkspaceValidationError('Chọn khách hàng của dự án để lưu hợp đồng.');
      if (!(await this.deps.store.customer.findById(actor.tenantId, customerId))) throw new CustomerNotFoundError();
    }

    const created = await this.deps.projects.create(actor, { ...projectInput, ...(customerId ? { customerId } : {}) });
    // Không bao giờ ném lỗi: dự án đã tạo là kết quả chính (như tạo dự án thường).
    const autoMembers = await this.deps.projects.applyAutoUnits(actor, created).catch(() => undefined);
    const project: ProjectCreatedResponse = autoMembers ? { ...created, autoMembers } : created;

    const tasks = await this.createTree(actor, project.id, items);
    const contractResult = checked.skipped
      ? { status: 'skipped' as const, message: checked.skipped }
      : await this.attachContract(actor, accessToken, project.id, customerId, contract);
    return { ...project, tasks, contract: contractResult };
  }

  /* ------------------------------------------------------------------ nội bộ */

  private async ask(
    model: ProposalModel,
    contractText: string,
    settings: ProjectProposalSettings,
    projectGroups: readonly string[],
  ): Promise<ParsedProposal> {
    const messages = [
      {
        role: 'system' as const,
        content: projectProposalSystemPrompt({
          ownCompanies: settings.ownCompanies,
          maxItems: settings.maxItems,
          projectGroups,
          extraInstructions: settings.extraInstructions,
        }),
      },
      { role: 'user' as const, content: projectProposalUserMessage(contractText) },
    ];
    // Câu trả lời hỏng (không phải JSON, bị cắt, cây rỗng) thì hỏi lại đúng một lần.
    for (let attempt = 1; ; attempt += 1) {
      let content: string;
      let finishReason: string | undefined;
      try {
        ({ content, finishReason } = await model.chat(messages, {
          jsonSchema: { name: 'project_proposal', schema: projectProposalSchema(projectGroups) },
          maxTokens: PROJECT_PROPOSAL_MAX_TOKENS,
          temperature: PROJECT_PROPOSAL_TEMPERATURE,
        }));
      } catch (error) {
        throw asProposalError(error);
      }
      try {
        if (finishReason === 'length') throw new ProposalOutputError('truncated');
        const parsed = parseProposal(extractJson(content), contractText, {
          useMilestones: settings.useMilestones,
          // Chỉ cắt ở giới hạn an toàn (chừa chỗ cho nhóm khung); số mục trong Cài đặt là gợi ý, vượt thì cảnh báo.
          maxItems: PROJECT_PROPOSAL_LIMITS.maxItems - settings.groups.length,
          suggestedItems: settings.maxItems,
        });
        return this.dropOwnCompany(parsed, settings.ownCompanies);
      } catch (error) {
        if (!(error instanceof ProposalOutputError)) throw error;
        if (attempt >= 2) throw proposalError('AI_INVALID_OUTPUT');
      }
    }
  }

  /** Mô hình vẫn lấy nhầm chính doanh nghiệp mình làm khách thì bỏ gợi ý khách (người dùng tự chọn). */
  private dropOwnCompany(parsed: ParsedProposal, ownCompanies: readonly string[]): ParsedProposal {
    const customer = parsed.project.customerName ? groundingKey(parsed.project.customerName) : '';
    const own = ownCompanies.map(groundingKey).filter(Boolean);
    if (!customer || !own.some((name) => customer.includes(name) || name.includes(customer))) return parsed;
    const { customerName: _own, ...project } = parsed.project;
    return { ...parsed, project };
  }

  /** Điền sẵn từ Kinh doanh (dữ liệu hệ thống đáng tin hơn chữ mô hình đọc) và ẩn giá trị khi không được xem tiền. */
  private finish(
    actor: WorkspaceActor,
    parsed: ParsedProposal,
    source: ProjectProposalSource,
    crm: CrmContractRecord | undefined,
    settings: ProjectProposalSettings,
    projectGroups: readonly string[],
  ): ProjectProposal {
    const { projectGroup, ...aiProject } = parsed.project;
    const merged = crm
      ? {
          ...aiProject,
          customerName: crm.customerName || aiProject.customerName,
          ...(crm.customerId ? { crmCustomerId: crm.customerId } : {}),
          ...(crm.validFrom ? { startDate: crm.validFrom } : {}),
          ...(crm.validTo && (!crm.validFrom || crm.validTo >= crm.validFrom) ? { endDate: crm.validTo } : {}),
        }
      : { ...aiProject };
    if (merged.startDate && merged.endDate && merged.endDate < merged.startDate) {
      delete (merged as { endDate?: string }).endDate;
    }
    const contract = crm
      ? {
          code: crm.code,
          name: crm.title || parsed.contract.name,
          ...(crm.value ? { value: crm.value } : parsed.contract.value ? { value: parsed.contract.value } : {}),
          ...(crm.signedDate ? { signedDate: crm.signedDate } : parsed.contract.signedDate ? { signedDate: parsed.contract.signedDate } : {}),
        }
      : parsed.contract;
    const { value, ...withoutValue } = contract;
    const showValue = canSeeContractValue(actor) && value !== undefined;
    // Nhóm dự án chỉ nhận khi có trong danh mục (so không phân biệt hoa thường), trả đúng tên trong danh mục.
    const projectType = projectGroup
      ? projectGroups.find((name) => name.toLocaleLowerCase('vi') === projectGroup.toLocaleLowerCase('vi'))
      : undefined;
    const name = buildProposalProjectName(settings.nameTemplate, {
      ten: merged.name,
      khach: merged.customerName ?? '',
      gia_tri: showValue ? formatProposalValue(value) : '',
      so_hd: contract.code ?? '',
    }).slice(0, 200);
    return {
      project: { ...merged, name, ...(projectType ? { projectType } : {}) },
      contract: showValue ? { ...withoutValue, value } : withoutValue,
      items: arrangeProposal(parsed.sections, settings),
      warnings: parsed.warnings,
      source,
    };
  }

  private async checkContract(
    actor: WorkspaceActor,
    accessToken: string | undefined,
    input: ProposalContractInput | undefined,
  ): Promise<{ readonly input: ProposalContractInput; readonly skipped?: string }> {
    const mode = input?.mode ?? 'none';
    if (mode === 'none') return { input: { mode: 'none' } };
    if (mode === 'crm') {
      const crmContractId = (input as { crmContractId?: unknown }).crmContractId;
      if (typeof crmContractId !== 'string' || !crmContractId.trim()) {
        throw new WorkspaceValidationError('Chọn hợp đồng Kinh doanh để gắn với dự án.');
      }
      const record = await this.activeCrmContract(this.viewer(actor, accessToken), crmContractId.trim());
      return { input: { mode: 'crm', crmContractId: record.id } };
    }
    if (mode === 'create') {
      // Không có quyền tạo hợp đồng thì vẫn tạo dự án, chỉ bỏ phần lưu hợp đồng (giao diện đã ẩn lựa chọn này).
      if (!actor.isTenantAdmin && actor.canWriteCustomers === false) {
        return { input: { mode: 'none' }, skipped: 'Bạn không có quyền tạo hợp đồng nên hợp đồng chưa được lưu.' };
      }
      const raw = input as { code?: unknown; name?: unknown; value?: unknown; signedDate?: unknown };
      const code = typeof raw.code === 'string' ? raw.code.trim() : '';
      const name = typeof raw.name === 'string' ? raw.name.trim() : '';
      if (!code) throw new WorkspaceValidationError('Mã hợp đồng không được để trống.');
      if (code.length > WORKSPACE_CODE_MAX_LENGTH) {
        throw new WorkspaceValidationError(`Mã hợp đồng dài tối đa ${WORKSPACE_CODE_MAX_LENGTH} ký tự.`);
      }
      if (!name) throw new WorkspaceValidationError('Tên hợp đồng không được để trống.');
      if (name.length > 200) throw new WorkspaceValidationError('Tên hợp đồng dài tối đa 200 ký tự.');
      if (raw.signedDate !== undefined && raw.signedDate !== '' && !isValidDateOnly(raw.signedDate)) {
        throw new WorkspaceValidationError('Ngày ký không hợp lệ.');
      }
      if (raw.value !== undefined && raw.value !== null && (typeof raw.value !== 'number' || !Number.isFinite(raw.value) || raw.value < 0)) {
        throw new WorkspaceValidationError('Giá trị hợp đồng không hợp lệ.');
      }
      if (await this.deps.store.contract.findByCode(actor.tenantId, code)) throw new ContractCodeConflictError(code);
      return {
        input: {
          mode: 'create',
          code,
          name,
          ...(typeof raw.value === 'number' ? { value: raw.value } : {}),
          ...(typeof raw.signedDate === 'string' && raw.signedDate ? { signedDate: raw.signedDate } : {}),
        },
      };
    }
    throw new WorkspaceValidationError('Cách lưu hợp đồng không hợp lệ.');
  }

  /** Tạo cây theo thứ tự cha trước con; cha lỗi thì các con của nó cũng tính là lỗi (không tạo lạc chỗ). */
  private async createTree(
    actor: WorkspaceActor,
    projectId: string,
    items: ReturnType<typeof validateProposalItems>,
  ): Promise<{ created: number; failed: number }> {
    const flat = flattenProposalTree(items);
    const ids: (string | undefined)[] = [];
    let created = 0;
    let failed = 0;
    for (const entry of flat) {
      const parentId = entry.parentIndex === undefined ? undefined : ids[entry.parentIndex];
      if (entry.parentIndex !== undefined && !parentId) {
        ids.push(undefined);
        failed += 1;
        continue;
      }
      try {
        const item = await this.deps.workItems.create(actor, {
          projectId,
          ...(parentId ? { parentId } : {}),
          title: entry.item.title,
          itemType: entry.item.itemType,
          ...(entry.item.description ? { description: entry.item.description } : {}),
          ...(entry.item.plannedStart ? { plannedStart: entry.item.plannedStart } : {}),
          ...(entry.item.plannedEnd ? { plannedEnd: entry.item.plannedEnd } : {}),
        });
        ids.push(item.id);
        created += 1;
      } catch {
        ids.push(undefined);
        failed += 1;
      }
    }
    return { created, failed };
  }

  private async attachContract(
    actor: WorkspaceActor,
    accessToken: string | undefined,
    projectId: string,
    customerId: string | undefined,
    contract: ProposalContractInput,
  ): Promise<ProposalContractResult> {
    if (contract.mode === 'none') return { status: 'skipped' };
    try {
      if (contract.mode === 'crm') {
        const linked = await this.deps.related.linkToProject(actor, accessToken, projectId, {
          kind: CRM_CONTRACT_KIND,
          objectId: contract.crmContractId,
        });
        return { status: 'linked', contractId: linked.objectId };
      }
      const saved = await this.deps.contracts.create(actor, {
        customerId: customerId as string,
        code: contract.code,
        name: contract.name,
        status: 'active',
        ...(contract.value !== undefined ? { value: contract.value } : {}),
        ...(contract.signedDate ? { signedDate: contract.signedDate } : {}),
        projectId,
      });
      return { status: 'created', contractId: saved.id };
    } catch (error) {
      return {
        status: 'failed',
        message: error instanceof WorkspaceError ? error.message : 'Không gắn được hợp đồng với dự án. Vui lòng gắn lại trong dự án.',
      };
    }
  }

  private async activeCrmContract(viewer: CrmViewer, crmContractId: string): Promise<CrmContractRecord> {
    const record = await this.crmSource().contract(viewer, crmContractId);
    if (record.status !== CRM_ACTIVE_STATUS) throw proposalError('CRM_CONTRACT_NOT_ACTIVE');
    return record;
  }

  private crmSource(): CrmContractSource {
    if (!this.deps.crm) throw proposalError('CRM_UNAVAILABLE');
    return this.deps.crm;
  }

  private viewer(actor: WorkspaceActor, accessToken: string | undefined): CrmViewer {
    if (!accessToken) {
      throw new WorkspaceError('UNAUTHENTICATED', 'Phiên đăng nhập không hợp lệ. Vui lòng đăng nhập lại.', 401);
    }
    return { tenantId: actor.tenantId, userId: actor.userId, accessToken };
  }
}

/** Cùng điều kiện với tạo dự án thường (`ProjectService.create`) và cờ `canCreateProjects` của status. */
function requireCreateProjects(actor: WorkspaceActor): void {
  if (!actor.canWriteTasks || (!actor.isTenantAdmin && actor.canCreateProjects === false)) {
    throw new WorkspaceActionForbiddenError('Bạn không có quyền tạo dự án.');
  }
}

/** Cùng điều kiện với giá trị hợp đồng ở `ContractService`. */
function canSeeContractValue(actor: WorkspaceActor): boolean {
  return actor.isTenantAdmin || actor.canReadFinance !== false;
}

/** Sửa cài đặt "Tạo dự án từ hợp đồng": cùng luật với các danh mục khác trong Cài đặt. */
export function canEditProposalSettings(actor: Pick<WorkspaceActor, 'canManage' | 'isTenantAdmin'>): boolean {
  return actor.canManage || actor.isTenantAdmin;
}

