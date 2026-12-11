import {
  CONTRACT_STATUSES,
  type Contract,
  type ContractStatus,
  type CreateContractRequest,
  type UpdateContractRequest,
  WORKSPACE_CODE_MAX_LENGTH,
} from '@enterprise-platform/contracts-workspace';
import {
  ContractCodeConflictError,
  ContractNotFoundError,
  CustomerNotFoundError,
  ProjectNotFoundError,
  WorkspaceActionForbiddenError,
  WorkspaceValidationError,
} from '../domain/workspace.error.js';
import type { ProjectService } from './project.service.js';
import { recordWorkspaceAudit } from './workspace-audit.js';
import type { WorkspaceActor } from './workspace.application.js';
import type { ContractUpdateModel, ContractWriteModel, WorkspaceStore } from './workspace-store.port.js';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Hợp đồng của khách hàng.
 *
 * Mỗi hợp đồng thuộc đúng một khách hàng; khách hàng chủ quản được chốt lúc
 * tạo và không đổi. Mã hợp đồng duy nhất trong tenant.
 *
 * Quyền tenant: tạo/sửa cần `workspace.customer.write`, xoá cần `workspace.customer.delete`, và giá trị hợp đồng
 * chỉ thấy/sửa được khi có `workspace.finance.read` (thiếu thì bỏ trường `value`, không báo lỗi). Cờ vắng (lời gọi
 * nội bộ, test) không chặn; guard luôn đặt giá trị thật.
 */
export class ContractService {
  constructor(
    private readonly store: WorkspaceStore,
    /** Để kiểm người gọi thấy được dự án khi gắn hợp đồng vào dự án. Vắng (test) thì chỉ kiểm dự án tồn tại. */
    private readonly projects?: Pick<ProjectService, 'access'>,
  ) {}

  async listByCustomer(actor: WorkspaceActor, customerId: string): Promise<readonly Contract[]> {
    const customer = await this.store.customer.findById(actor.tenantId, customerId);
    if (!customer) throw new CustomerNotFoundError();
    return (await this.store.contract.listByCustomer(actor.tenantId, customerId)).map((contract) =>
      withVisibleValue(actor, contract),
    );
  }

  async create(actor: WorkspaceActor, input: CreateContractRequest): Promise<Contract> {
    requireCustomerWrite(actor);
    const customerId = requireUuid(input.customerId, 'Khách hàng');
    const customer = await this.store.customer.findById(actor.tenantId, customerId);
    if (!customer) throw new CustomerNotFoundError();

    const code = requireCode(input.code, 'Mã hợp đồng');
    const name = requireText(input.name, 'Tên hợp đồng', 200);
    const status = input.status === undefined ? 'draft' : parseStatus(input.status);

    const existing = await this.store.contract.findByCode(actor.tenantId, code);
    if (existing) throw new ContractCodeConflictError(code);

    const model: ContractWriteModel = {
      customerId,
      code,
      name,
      status,
      // Thiếu quyền xem tài chính thì không nhận giá trị (bỏ qua, như người không thấy ô này).
      value: canSeeContractValue(actor) ? optionalValue(input.value) : null,
      signedDate: optionalDate(input.signedDate, 'Ngày ký'),
      note: optionalText(input.note),
      projectId: await this.resolveProjectId(actor, input.projectId),
    };
    const created = await this.store.contract.create(actor.tenantId, actor.userId, model);
    await recordWorkspaceAudit(this.store, actor.tenantId, {
      actorUserId: actor.userId,
      action: 'contract.create',
      entityType: 'contract',
      entityId: created.id,
      summary: { customerId, code, value: model.value, projectId: model.projectId },
    });
    return withVisibleValue(actor, created);
  }

  async update(
    actor: WorkspaceActor,
    contractId: string,
    input: UpdateContractRequest,
  ): Promise<Contract> {
    requireCustomerWrite(actor);
    const existing = await this.store.contract.findById(actor.tenantId, contractId);
    if (!existing) throw new ContractNotFoundError();

    const body = input ?? {};
    const patch: { -readonly [Key in keyof ContractUpdateModel]?: ContractUpdateModel[Key] } = {};
    if (body.name !== undefined) patch.name = requireText(body.name, 'Tên hợp đồng', 200);
    if (body.status !== undefined) patch.status = parseStatus(body.status);
    // Giá trị bị ẩn với người này: bỏ qua thay vì ghi đè (ô trống do bị ẩn không được hiểu là "xoá giá trị").
    if (body.value !== undefined && canSeeContractValue(actor)) patch.value = optionalValue(body.value);
    if (body.signedDate !== undefined) patch.signedDate = optionalDate(body.signedDate, 'Ngày ký');
    if (body.note !== undefined) patch.note = optionalText(body.note);
    if (body.projectId !== undefined) {
      patch.projectId = await this.resolveProjectId(actor, body.projectId, existing.projectId);
    }

    const updated = await this.store.contract.update(actor.tenantId, contractId, patch);
    await recordWorkspaceAudit(this.store, actor.tenantId, {
      actorUserId: actor.userId,
      action: 'contract.update',
      entityType: 'contract',
      entityId: contractId,
      summary: {
        before: { value: existing.value ?? null, status: existing.status, projectId: existing.projectId ?? null },
        after: patch,
      },
    });
    return withVisibleValue(actor, updated);
  }

  /**
   * Chuẩn hoá con trỏ dự án của hợp đồng: rỗng/`null` thì gỡ liên kết; có thì
   * phải là một dự án đang tồn tại người gọi thấy được.
   */
  private async resolveProjectId(
    actor: WorkspaceActor,
    value: unknown,
    /** Dự án đang gắn sẵn: gửi lại đúng giá trị cũ thì không phải kiểm quyền xem lại. */
    current?: string,
  ): Promise<string | null> {
    if (value == null || value === '') return null;
    const projectId = requireUuid(value, 'Dự án');
    const project = await this.store.project.findById(actor.tenantId, projectId);
    if (!project) throw new ProjectNotFoundError(projectId);
    // Chỉ gắn vào dự án người gọi thấy được (thành viên, hoặc quản trị): ném 403 nếu không.
    if (projectId !== current) await this.projects?.access(actor, projectId);
    return projectId;
  }

  async remove(actor: WorkspaceActor, contractId: string): Promise<void> {
    if (!actor.isTenantAdmin && actor.canDeleteCustomers === false) {
      throw new WorkspaceActionForbiddenError('Bạn không có quyền xoá hợp đồng.');
    }
    const existing = await this.store.contract.findById(actor.tenantId, contractId);
    if (!existing) throw new ContractNotFoundError();
    await this.store.contract.remove(actor.tenantId, contractId);
    await recordWorkspaceAudit(this.store, actor.tenantId, {
      actorUserId: actor.userId,
      action: 'contract.delete',
      entityType: 'contract',
      entityId: contractId,
      summary: { code: existing.code, customerId: existing.customerId, value: existing.value ?? null },
    });
  }
}

/** Giá trị hợp đồng là số tiền: cần `workspace.finance.read` (cờ vắng là không chặn). */
function canSeeContractValue(actor: WorkspaceActor): boolean {
  return actor.isTenantAdmin || actor.canReadFinance !== false;
}

/** Bỏ trường `value` khi người gọi không được xem tiền; vắng hẳn, không phải null. */
export function withVisibleValue(actor: WorkspaceActor, contract: Contract): Contract {
  if (canSeeContractValue(actor)) return contract;
  const { value: _hidden, ...rest } = contract;
  return rest;
}

function requireCustomerWrite(actor: WorkspaceActor): void {
  if (!actor.isTenantAdmin && actor.canWriteCustomers === false) {
    throw new WorkspaceActionForbiddenError('Bạn không có quyền tạo hoặc sửa hợp đồng.');
  }
}

function parseStatus(value: unknown): ContractStatus {
  const text = String(value ?? '');
  if (!(CONTRACT_STATUSES as readonly string[]).includes(text)) {
    throw new WorkspaceValidationError(`Trạng thái hợp đồng "${text}" không hợp lệ.`);
  }
  return text as ContractStatus;
}

function requireText(value: unknown, label: string, maxLength: number): string {
  const text = String(value ?? '').trim();
  if (!text) throw new WorkspaceValidationError(`${label} không được để trống.`);
  if (text.length > maxLength) {
    throw new WorkspaceValidationError(`${label} không được dài quá ${maxLength} ký tự.`);
  }
  return text;
}

function optionalText(value: unknown): string | null {
  const text = typeof value === 'string' ? value.trim() : '';
  return text || null;
}

function requireUuid(value: unknown, label: string): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!UUID.test(text)) {
    throw new WorkspaceValidationError(`Hãy chọn ${label.toLowerCase()} hợp lệ.`);
  }
  return text;
}

/** Giá trị hợp đồng: rỗng thì gỡ số; có thì phải là số không âm. */
function optionalValue(value: unknown): number | null {
  if (value == null || value === '') return null;
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0) {
    throw new WorkspaceValidationError('Giá trị hợp đồng phải là số không âm.');
  }
  return amount;
}

function optionalDate(value: unknown, label: string): string | null {
  if (value == null || value === '') return null;
  const text = String(value).slice(0, 10);
  if (!DATE.test(text) || Number.isNaN(Date.parse(text))) {
    throw new WorkspaceValidationError(`${label} không hợp lệ.`);
  }
  return text;
}

/** Mã người dùng tự đặt: chữ gì cũng được, chỉ cắt khoảng trắng hai đầu và giới hạn độ dài. */
function requireCode(value: unknown, label: string): string {
  const code = String(value ?? '').trim();
  if (!code) throw new WorkspaceValidationError(`${label} không được để trống.`);
  if (code.length > WORKSPACE_CODE_MAX_LENGTH) {
    throw new WorkspaceValidationError(`${label} dài tối đa ${WORKSPACE_CODE_MAX_LENGTH} ký tự.`);
  }
  return code;
}
