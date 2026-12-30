import {
  CONTRACT_PROCESS_LIMITS,
  CONTRACT_STATUS_LABELS,
  DEFAULT_CONTRACT_PROCESS_SETTINGS,
  type ContractDetail,
  type ContractProcessSettings,
  type ContractProcessStep,
  type ContractStepGate,
} from '@enterprise-platform/contracts-crm';
import {
  applicableSteps,
  buildStepProgress,
  matchesAssignee,
  normalizeContractProcessSettings,
  stepStatuses,
} from '../domain/contract-process.js';
import { CrmConflictError, CrmForbiddenError, CrmNotFoundError, CrmValidationError } from '../domain/crm.error.js';
import { optionalText } from '../domain/fields.js';
import type { ContractProcessStore } from './contract-process-store.port.js';
import { requireSalesManager } from './crm-access.js';
import type { CrmActor } from './crm-actor.js';
import type { OrganizationDirectory } from './organization-scope.port.js';

/** Chặn trình duyệt, xác nhận khi còn bước bắt buộc chưa xong. */
export function assertContractStepsDone(detail: ContractDetail, gates: readonly ContractStepGate[], action: string): void {
  const pending = (detail.processSteps ?? []).filter((step) => !step.done && gates.includes(step.gate));
  if (!pending.length) return;
  throw new CrmConflictError(
    'CONTRACT_STEPS_PENDING',
    `Còn bước chưa xong: ${pending.map((step) => `"${step.name}"`).join(', ')}. Hãy đánh dấu xong rồi ${action}.`,
    { steps: pending.map((step) => step.stepId) },
  );
}

/** Người xem ghi được hợp đồng này (không chỉ thấy nhờ phạm vi nhánh). */
const writes = (actor: CrmActor, detail: ContractDetail) => actor.canWriteContract && !detail.readOnly;

/**
 * Cấu hình bước chuẩn bị hợp đồng, người ký và việc đánh dấu xong, mở lại từng bước. Bước có người thực hiện thì chỉ
 * người khớp (hoặc quản trị viên công ty) làm được; không có thì theo quyền ghi hợp đồng. Người gọi (`ContractService`)
 * đã đọc hợp đồng theo phạm vi xem.
 */
export class ContractProcessService {
  constructor(
    private readonly store: ContractProcessStore,
    private readonly organization?: OrganizationDirectory,
  ) {}

  async settings(actor: CrmActor): Promise<ContractProcessSettings> {
    return (await this.store.settings(actor.tenantId)) ?? DEFAULT_CONTRACT_PROCESS_SETTINGS;
  }

  async saveSettings(actor: CrmActor, request: unknown): Promise<ContractProcessSettings> {
    requireSalesManager(actor);
    const settings = normalizeContractProcessSettings(request);
    const ids = [...new Set(settings.steps.flatMap((step) => step.documentTypeId ?? []))];
    if (ids.length) {
      const known = await this.store.documentTypeNames(actor.tenantId, ids);
      const missing = settings.steps.find((step) => step.documentTypeId && !known.has(step.documentTypeId));
      if (missing) {
        throw new CrmValidationError('UNKNOWN_DOCUMENT_TYPE', `Bước "${missing.name}": loại tài liệu không còn; hãy chọn lại.`);
      }
    }
    await this.store.saveSettings(actor.tenantId, settings, actor.userId);
    return this.settings(actor);
  }

  /** Kèm các bước và cách ghi người ký vào chi tiết hợp đồng. */
  async decorate(actor: CrmActor, detail: ContractDetail): Promise<ContractDetail> {
    const settings = await this.store.settings(actor.tenantId);
    // Chưa từng cấu hình thì không thể có bước đã xong: khỏi đọc thêm.
    if (!settings) return { ...detail, processSteps: [], signerMode: 'OFF' };
    const completions = await this.store.completions(actor.tenantId, detail.id);
    const steps = applicableSteps(settings, detail.type);
    const open = steps.filter((step) => !completions.some((completion) => completion.stepId === step.id));
    const typeIds = [...new Set(steps.flatMap((step) => step.documentTypeId ?? []))];
    const [documentTypeNames, uploadedDocumentTypes, memberNodes] = await Promise.all([
      typeIds.length ? this.store.documentTypeNames(actor.tenantId, typeIds) : new Map<string, string>(),
      open.some((step) => step.requireDocument) ? this.store.uploadedDocumentTypes(actor.tenantId, detail.id) : [],
      // Không đọc được sơ đồ tổ chức: người theo đơn vị, chức danh tạm thời chưa làm được.
      this.needsOrganization(actor, steps) ? this.memberNodes(actor).catch(() => []) : [],
    ]);
    return {
      ...detail,
      signerMode: settings.signerMode,
      processSteps: buildStepProgress({
        settings,
        contract: detail,
        completions,
        documentTypeNames,
        uploadedDocumentTypes,
        approvalPending: detail.approval?.status === 'PENDING',
        canWrite: writes(actor, detail),
        canAct: (step) => this.canAct(actor, detail, step, memberNodes),
      }),
    };
  }

  /** Bước phải làm lại khi hợp đồng Nháp bị sửa. */
  async resetStepIds(tenantId: string): Promise<string[]> {
    const settings = await this.store.settings(tenantId);
    return settings?.steps.filter((step) => step.active && step.resetOnEdit).map((step) => step.id) ?? [];
  }

  async complete(actor: CrmActor, detail: ContractDetail, stepId: string, note: unknown): Promise<void> {
    const { step, progress } = await this.find(actor, detail, stepId);
    if (progress.done) throw new CrmConflictError('STEP_ALREADY_DONE', `Bước "${step.name}" đã được đánh dấu xong.`);
    this.assertOpen(detail, step);
    if (!(await this.allowed(actor, detail, step))) {
      throw new CrmForbiddenError(
        step.assignees.length
          ? `Chỉ người được giao bước "${step.name}" mới đánh dấu xong được.`
          : 'Bạn không có quyền quản lý hợp đồng.',
      );
    }
    const text = optionalText(note, CONTRACT_PROCESS_LIMITS.note, 'nội dung');
    if (step.requireNote && !text) {
      throw new CrmValidationError('NOTE_REQUIRED', `Vui lòng ghi nội dung khi đánh dấu xong bước "${step.name}".`);
    }
    if (progress.blocker) throw new CrmConflictError('STEP_BLOCKED', progress.blocker);
    await this.store.complete(actor.tenantId, detail.id, {
      stepId: step.id,
      stepName: step.name,
      note: text,
      actorId: actor.userId,
      revision: detail.revision,
      allowedStatuses: stepStatuses(step.gate),
    });
  }

  /** `voidApproval`: bỏ lần duyệt đã xong (bước phải xong trước khi trình duyệt thì phải trình lại). */
  async reopen(
    actor: CrmActor,
    detail: ContractDetail,
    stepId: string,
    reason: unknown,
    voidApproval: () => Promise<void>,
  ): Promise<void> {
    const { step, progress } = await this.find(actor, detail, stepId);
    if (!progress.done) throw new CrmConflictError('STEP_NOT_DONE', `Bước "${step.name}" chưa được đánh dấu xong.`);
    this.assertOpen(detail, step);
    if (!writes(actor, detail) && !(await this.allowed(actor, detail, step))) {
      throw new CrmForbiddenError(`Bạn không có quyền mở lại bước "${step.name}".`);
    }
    const text = optionalText(reason, CONTRACT_PROCESS_LIMITS.note, 'lý do');
    if (!text) throw new CrmValidationError('REASON_REQUIRED', 'Phải ghi lý do mở lại bước.');
    if (step.gate !== 'NONE' && detail.approval?.status === 'PENDING') {
      throw new CrmConflictError('APPROVAL_PENDING', 'Đang chờ duyệt; hãy thu hồi lần trình duyệt trước khi mở lại bước.');
    }
    if (step.gate === 'SUBMIT') await voidApproval();
    await this.store.reopen(actor.tenantId, detail.id, {
      stepId: step.id,
      stepName: step.name,
      reason: text,
      actorId: actor.userId,
      allowedStatuses: stepStatuses(step.gate),
      blockWhilePending: step.gate !== 'NONE',
    });
  }

  private async find(actor: CrmActor, detail: ContractDetail, stepId: string) {
    const settings = await this.store.settings(actor.tenantId);
    const step = settings && applicableSteps(settings, detail.type).find((item) => item.id === stepId);
    const progress = detail.processSteps?.find((item) => item.stepId === stepId);
    if (!step || !progress) throw new CrmNotFoundError('Bước này không còn áp dụng cho hợp đồng; vui lòng tải lại.');
    return { step, progress };
  }

  private assertOpen(detail: ContractDetail, step: ContractProcessStep): void {
    if (stepStatuses(step.gate).includes(detail.status)) return;
    throw new CrmConflictError(
      'INVALID_CONTRACT_TRANSITION',
      `Hợp đồng đang ở trạng thái "${CONTRACT_STATUS_LABELS[detail.status]}", không thao tác được bước này.`,
    );
  }

  private canAct(actor: CrmActor, detail: ContractDetail, step: ContractProcessStep, memberNodes: readonly string[]): boolean {
    if (!step.assignees.length) return writes(actor, detail);
    return actor.isTenantAdmin || matchesAssignee(step.assignees, actor.userId, memberNodes);
  }

  /** Như `canAct` nhưng khi ghi: cần sơ đồ tổ chức mà không đọc được thì từ chối kèm lý do. */
  private async allowed(actor: CrmActor, detail: ContractDetail, step: ContractProcessStep): Promise<boolean> {
    if (this.canAct(actor, detail, step, [])) return true;
    if (!this.needsOrganization(actor, [step])) return false;
    const nodes = await this.memberNodes(actor).catch(() => {
      throw new CrmForbiddenError('Chưa đọc được sơ đồ tổ chức để kiểm người thực hiện; vui lòng thử lại sau ít phút.');
    });
    return this.canAct(actor, detail, step, nodes);
  }

  private needsOrganization(actor: CrmActor, steps: readonly ContractProcessStep[]): boolean {
    return !actor.isTenantAdmin && steps.some((step) => step.assignees.some((assignee) => assignee.type !== 'user'));
  }

  private async memberNodes(actor: CrmActor): Promise<readonly string[]> {
    if (!this.organization) throw new Error('Organization directory is not configured.');
    return (await this.organization.structure(actor.tenantId)).memberNodes.get(actor.userId) ?? [];
  }
}
