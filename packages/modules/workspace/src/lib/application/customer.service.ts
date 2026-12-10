import {
  type Contract,
  type CreateCustomerRequest,
  type Customer,
  type CustomerSummary,
  type UpdateCustomerRequest,
  WORKSPACE_CODE_MAX_LENGTH,
} from '@enterprise-platform/contracts-workspace';
import {
  CustomerCodeConflictError,
  CustomerManagedByCrmError,
  CustomerNotFoundError,
  WorkspaceActionForbiddenError,
  WorkspaceValidationError,
} from '../domain/workspace.error.js';
import { withVisibleValue } from './contract.service.js';
import { recordWorkspaceAudit } from './workspace-audit.js';
import type { WorkspaceActor } from './workspace.application.js';
import type { CustomerUpdateModel, CustomerWriteModel, WorkspaceStore } from './workspace-store.port.js';

/**
 * Khách hàng chủ quản của dự án.
 *
 * Không có khái niệm thành viên hay phạm vi như dự án: ai dùng được Workspace
 * cũng ĐỌC được danh mục khách hàng của tenant; tạo/sửa cần `workspace.customer.write`, xoá cần
 * `workspace.customer.delete`, giá trị hợp đồng cần `workspace.finance.read`. Mã khách hàng là
 * định danh người dùng đọc nên phải duy nhất trong tenant; không xoá được khách
 * hàng khi còn hợp đồng hoặc dự án trỏ tới.
 *
 * Tenant bật Bán hàng (D1): khách hàng là bản sao của Bán hàng, chỉ đọc ở đây;
 * tạo, sửa, xoá trả 409 `CUSTOMER_MANAGED_BY_CRM`. Không truyền `crmSource`
 * (hoặc tenant không bật crm) thì hành vi như cũ.
 */
export class CustomerService {
  constructor(
    private readonly store: WorkspaceStore,
    private readonly crmSource?: { enabled(tenantId: string): Promise<boolean> },
  ) {}

  private async assertManagedHere(tenantId: string): Promise<void> {
    if (this.crmSource && (await this.crmSource.enabled(tenantId))) throw new CustomerManagedByCrmError();
  }

  async list(
    actor: WorkspaceActor,
    query?: { readonly search?: string },
  ): Promise<readonly CustomerSummary[]> {
    return this.store.customer.list(actor.tenantId, {
      search: query?.search?.trim() || undefined,
    });
  }

  /** Khách hàng kèm toàn bộ hợp đồng của họ. */
  async detail(
    actor: WorkspaceActor,
    customerId: string,
  ): Promise<{ customer: Customer; contracts: readonly Contract[] }> {
    const customer = await this.store.customer.findById(actor.tenantId, customerId);
    if (!customer) throw new CustomerNotFoundError();
    const contracts = (await this.store.contract.listByCustomer(actor.tenantId, customerId)).map((contract) =>
      withVisibleValue(actor, contract),
    );
    return { customer, contracts };
  }

  async create(actor: WorkspaceActor, input: CreateCustomerRequest): Promise<Customer> {
    requireCustomerWrite(actor);
    await this.assertManagedHere(actor.tenantId);
    const code = requireCode(input.code, 'Mã khách hàng');
    const name = requireText(input.name, 'Tên khách hàng', 200);

    // Kiểm tra trước để trả mã lỗi rõ ràng; UNIQUE trên cột `code` vẫn là chốt
    // chặn thật khi hai request vào cùng lúc.
    const existing = await this.store.customer.findByCode(actor.tenantId, code);
    if (existing) throw new CustomerCodeConflictError(code);

    const model: CustomerWriteModel = { code, name, note: optionalText(input.note) };
    const created = await this.store.customer.create(actor.tenantId, actor.userId, model);
    await recordWorkspaceAudit(this.store, actor.tenantId, {
      actorUserId: actor.userId,
      action: 'customer.create',
      entityType: 'customer',
      entityId: created.id,
      summary: { code, name },
    });
    return created;
  }

  async update(
    actor: WorkspaceActor,
    customerId: string,
    input: UpdateCustomerRequest,
  ): Promise<Customer> {
    requireCustomerWrite(actor);
    await this.assertManagedHere(actor.tenantId);
    const existing = await this.store.customer.findById(actor.tenantId, customerId);
    if (!existing) throw new CustomerNotFoundError();

    const body = input ?? {};
    const patch: { -readonly [Key in keyof CustomerUpdateModel]?: CustomerUpdateModel[Key] } = {};
    if (body.name !== undefined) patch.name = requireText(body.name, 'Tên khách hàng', 200);
    if (body.note !== undefined) patch.note = optionalText(body.note);

    const updated = await this.store.customer.update(actor.tenantId, customerId, patch);
    await recordWorkspaceAudit(this.store, actor.tenantId, {
      actorUserId: actor.userId,
      action: 'customer.update',
      entityType: 'customer',
      entityId: customerId,
      summary: { before: { name: existing.name }, after: patch },
    });
    return updated;
  }

  /** Xoá khách hàng: chỉ khi không còn hợp đồng và không còn dự án trỏ tới. */
  async remove(actor: WorkspaceActor, customerId: string): Promise<void> {
    if (!actor.isTenantAdmin && actor.canDeleteCustomers === false) {
      throw new WorkspaceActionForbiddenError('Bạn không có quyền xoá khách hàng.');
    }
    await this.assertManagedHere(actor.tenantId);
    const existing = await this.store.customer.findById(actor.tenantId, customerId);
    if (!existing) throw new CustomerNotFoundError();

    const deps = await this.store.customer.dependents(actor.tenantId, customerId);
    if (deps.contractCount > 0 || deps.projectCount > 0) {
      const parts: string[] = [];
      if (deps.contractCount > 0) parts.push(`${deps.contractCount} hợp đồng`);
      if (deps.projectCount > 0) parts.push(`${deps.projectCount} dự án`);
      throw new WorkspaceValidationError(
        `Không xoá được khách hàng còn ${parts.join(' và ')} trỏ tới. Hãy gỡ chúng trước.`,
      );
    }
    await this.store.customer.remove(actor.tenantId, customerId);
    await recordWorkspaceAudit(this.store, actor.tenantId, {
      actorUserId: actor.userId,
      action: 'customer.delete',
      entityType: 'customer',
      entityId: customerId,
      summary: { code: existing.code, name: existing.name },
    });
  }
}

/** Tạo/sửa khách hàng cần `workspace.customer.write` (cờ vắng, vd lời gọi nội bộ và test, không chặn). */
function requireCustomerWrite(actor: WorkspaceActor): void {
  if (!actor.isTenantAdmin && actor.canWriteCustomers === false) {
    throw new WorkspaceActionForbiddenError('Bạn không có quyền tạo hoặc sửa khách hàng.');
  }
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

/** Mã người dùng tự đặt: chữ gì cũng được, chỉ cắt khoảng trắng hai đầu và giới hạn độ dài. */
function requireCode(value: unknown, label: string): string {
  const code = String(value ?? '').trim();
  if (!code) throw new WorkspaceValidationError(`${label} không được để trống.`);
  if (code.length > WORKSPACE_CODE_MAX_LENGTH) {
    throw new WorkspaceValidationError(`${label} dài tối đa ${WORKSPACE_CODE_MAX_LENGTH} ký tự.`);
  }
  return code;
}
