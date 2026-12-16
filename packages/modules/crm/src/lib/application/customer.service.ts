import {
  CRM_DUPLICATE_TAX_CODE,
  DEFAULT_CUSTOMER_KIND,
  type CreateCustomerRequest,
  type CrmPage,
  type CustomerDetail,
  type CustomerListQuery,
  type CustomerSummary,
  type SaveContactRequest,
  type SaveCustomerProfileRequest,
  CUSTOMER_PROFILE_NOTE_MAX,
  type TaxCodeMatch,
  type UpdateCustomerRequest,
} from '@enterprise-platform/contracts-crm';
import type { CrmCustomerReference } from '@enterprise-platform/contracts-integration';
import { CrmConflictError, CrmForbiddenError, CrmNotFoundError, CrmValidationError } from '../domain/crm.error.js';
import { normalizeCustomerCode } from '../domain/customer-code.js';
import {
  isUuid,
  normalizeSearch,
  optionalEmail,
  optionalId,
  optionalInteger,
  optionalMoney,
  optionalText,
  requiredText,
  requiredVersion,
} from '../domain/fields.js';
import { decodeCursor, pageLimit, pageNumber, sortParam } from '../domain/pagination.js';
import { optionalKindCode } from './customer-kind.service.js';
import { normalizeTaxCode } from '../domain/tax-code.js';
import { assertOwnerInScope, requireSalesWriter } from './crm-access.js';
import type { CrmActor } from './crm-actor.js';
import { branchOnlyOwner, type CrmDataScope, type CrmDataScopeService } from './data-scope.js';
import type { ContactRecord, CustomerRecord, CustomerStore } from './sales-store.port.js';

const CUSTOMER_NOT_FOUND = 'Không tìm thấy khách hàng.';

/** Số dòng mặc định và tối đa của một lần tra khách từ phân hệ khác. */
export const CUSTOMER_LOOKUP_LIMIT_DEFAULT = 20;
export const CUSTOMER_LOOKUP_LIMIT_MAX = 100;

/**
 * Khách hàng và người liên hệ.
 *
 * Đọc (`view`, `list` với `includeBranch`): trong phạm vi dữ liệu cộng phạm vi xem theo nhánh `crm.customer` (ngoài
 * phạm vi là 404).
 * Ghi: `crm.opportunity.write` và bản ghi phải trong phạm vi ghi (quy tắc "Báo cáo cho", không mở theo nhánh);
 * khách chỉ thấy nhờ nhánh thì 403. MST trùng với khách khác là cảnh báo, không
 * chặn: lần lưu đầu trả 409 `DUPLICATE_TAX_CODE` kèm khách đã có, người dùng
 * xác nhận (`confirmDuplicateTaxCode`) thì lưu.
 */
export class CustomerService {
  constructor(
    private readonly customers: CustomerStore,
    private readonly scopes: CrmDataScopeService,
  ) {}

  async list(actor: CrmActor, query: CustomerListQuery): Promise<CrmPage<CustomerSummary>> {
    const { read: scope } = await this.scopes.listAccess(actor, 'crm.customer', query.includeBranch);
    return this.customers.listCustomers(actor.tenantId, scope, {
      q: normalizeSearch(query.q),
      groupId: optionalId(query.groupId, 'nhóm khách hàng') ?? undefined,
      kind: optionalKindCode(query.kind),
      ownerUserId: optionalId(query.ownerUserId, 'người phụ trách') ?? undefined,
      cursor: decodeCursor(query.cursor),
      page: pageNumber(query.page),
      sort: sortParam(query.sort),
      limit: pageLimit(query.limit),
    });
  }

  /** Chi tiết cho màn xem (`GET customers/:id`): mở theo nhánh, khách ngoài phạm vi ghi gắn `readOnly`. */
  async view(actor: CrmActor, id: string): Promise<CustomerDetail> {
    const access = await this.scopes.access(actor, 'crm.customer');
    const detail = await this.require(actor.tenantId, access.read, id);
    return branchOnlyOwner(access, detail.ownerUserId) ? { ...detail, readOnly: true } : detail;
  }

  /** Khách trong phạm vi ghi (phân hệ khác dùng làm cổng trước khi ghi); không mở theo nhánh. */
  async get(actor: CrmActor, id: string): Promise<CustomerDetail> {
    const scope = await this.scopes.resolve(actor);
    return this.require(actor.tenantId, scope, id);
  }

  /** Khách khác đang dùng MST này, để giao diện cảnh báo ngay khi nhập. */
  async taxCodeMatches(actor: CrmActor, taxCode: unknown, excludeId?: unknown): Promise<TaxCodeMatch[]> {
    const normalized = normalizeTaxCode(taxCode);
    if (!normalized) return [];
    return this.customers.findByTaxCode(actor.tenantId, normalized, isUuid(excludeId) ? excludeId : undefined);
  }

  /**
   * Tra khách cho phân hệ khác (`GET /v1/internal/customers`, actor hệ thống):
   * Workspace chọn khách cho dự án và giữ bản sao theo D1. Theo `ids` (tối đa
   * `CUSTOMER_LOOKUP_LIMIT_MAX` id, id sai định dạng bị bỏ) hoặc chuỗi tìm; chỉ
   * trả mã, tên, MST, phiên bản.
   */
  async lookup(
    actor: CrmActor,
    query: { readonly search?: unknown; readonly ids?: unknown; readonly limit?: unknown },
  ): Promise<CrmCustomerReference[]> {
    const ids = parseIds(query.ids);
    const limit = lookupLimit(query.limit, ids);
    if (ids && !ids.length) return [];
    return this.customers.lookupCustomers(actor.tenantId, { q: normalizeSearch(query.search), ids, limit });
  }

  async create(actor: CrmActor, request: CreateCustomerRequest): Promise<CustomerDetail> {
    requireSalesWriter(actor);
    const scope = await this.scopes.resolve(actor);
    const code = normalizeCustomerCode(request.code);
    const record = this.record(request, actor.userId);
    assertCreditChangeAllowed(actor, record);
    assertOwnerInScope(scope, record.ownerUserId);
    await this.assertTaxCodeConfirmed(actor.tenantId, record.taxCode, request.confirmDuplicateTaxCode);
    const id = await this.customers.createCustomer(actor.tenantId, code, record, actor.userId);
    return this.require(actor.tenantId, { kind: 'all' }, id);
  }

  async update(actor: CrmActor, id: string, request: UpdateCustomerRequest): Promise<CustomerDetail> {
    requireSalesWriter(actor);
    const scope = await this.scopes.resolve(actor);
    const current = await this.requireWritable(actor, scope, id);
    const code = normalizeCustomerCode(request.code) ?? current.code;
    // Trường không gửi (undefined) giữ giá trị cũ; gửi `null` là xoá.
    const record = this.record(withDefaults(request, current), current.ownerUserId);
    assertCreditChangeAllowed(actor, record, current);
    if (record.ownerUserId !== current.ownerUserId) assertOwnerInScope(scope, record.ownerUserId);
    if (record.taxCode !== current.taxCode) {
      await this.assertTaxCodeConfirmed(actor.tenantId, record.taxCode, request.confirmDuplicateTaxCode, id);
    }
    await this.customers.updateCustomer(
      actor.tenantId,
      id,
      code,
      record,
      requiredVersion(request.version),
      actor.userId,
    );
    return this.require(actor.tenantId, { kind: 'all' }, id);
  }

  /** Chân dung khách hàng (P2F-03): chỉ người có quyền sửa khách, khách phải trong phạm vi dữ liệu. */
  async saveProfile(actor: CrmActor, id: string, request: SaveCustomerProfileRequest): Promise<CustomerDetail> {
    requireSalesWriter(actor);
    const scope = await this.scopes.resolve(actor);
    await this.requireWritable(actor, scope, id);
    const profileNote = optionalText(request?.profileNote, CUSTOMER_PROFILE_NOTE_MAX, 'chân dung khách hàng');
    const saved = await this.customers.saveProfileNote(
      actor.tenantId,
      id,
      profileNote,
      requiredVersion(request?.version),
      actor.userId,
    );
    if (!saved) throw new CrmNotFoundError(CUSTOMER_NOT_FOUND);
    return this.require(actor.tenantId, { kind: 'all' }, id);
  }

  async addContact(actor: CrmActor, customerId: string, request: SaveContactRequest): Promise<CustomerDetail> {
    requireSalesWriter(actor);
    const scope = await this.scopes.resolve(actor);
    await this.requireWritable(actor, scope, customerId);
    await this.customers.addContact(actor.tenantId, customerId, contactRecord(request), actor.userId);
    return this.require(actor.tenantId, scope, customerId);
  }

  async updateContact(
    actor: CrmActor,
    customerId: string,
    contactId: string,
    request: SaveContactRequest,
  ): Promise<CustomerDetail> {
    requireSalesWriter(actor);
    const scope = await this.scopes.resolve(actor);
    await this.requireWritable(actor, scope, customerId);
    const updated = await this.customers.updateContact(
      actor.tenantId,
      customerId,
      contactId,
      contactRecord(request),
      actor.userId,
    );
    if (!updated) throw new CrmNotFoundError('Không tìm thấy người liên hệ.');
    return this.require(actor.tenantId, scope, customerId);
  }

  /** Đặt người liên hệ chính; người chính cũ mất cờ trong cùng transaction. */
  async setPrimaryContact(actor: CrmActor, customerId: string, contactId: string): Promise<CustomerDetail> {
    requireSalesWriter(actor);
    const scope = await this.scopes.resolve(actor);
    const customer = await this.requireWritable(actor, scope, customerId);
    const contact = customer.contacts.find((item) => item.id === contactId);
    if (!contact) throw new CrmNotFoundError('Không tìm thấy người liên hệ.');
    await this.customers.updateContact(
      actor.tenantId,
      customerId,
      contactId,
      { ...contact, isPrimary: true },
      actor.userId,
    );
    return this.require(actor.tenantId, scope, customerId);
  }

  async deleteContact(actor: CrmActor, customerId: string, contactId: string): Promise<CustomerDetail> {
    requireSalesWriter(actor);
    const scope = await this.scopes.resolve(actor);
    await this.requireWritable(actor, scope, customerId);
    const deleted = await this.customers.deleteContact(actor.tenantId, customerId, contactId);
    if (!deleted) throw new CrmNotFoundError('Không tìm thấy người liên hệ.');
    return this.require(actor.tenantId, scope, customerId);
  }

  /** Khách trong phạm vi ghi; chỉ thấy nhờ phạm vi nhánh thì 403, không thấy thì 404. */
  private async requireWritable(actor: CrmActor, scope: CrmDataScope, id: string): Promise<CustomerDetail> {
    if (!isUuid(id)) throw new CrmNotFoundError(CUSTOMER_NOT_FOUND);
    const customer = await this.customers.getCustomer(actor.tenantId, scope, id);
    if (customer) return customer;
    await this.scopes.assertNotBranchOnly(actor, 'crm.customer', (read) => this.customers.getCustomer(actor.tenantId, read, id));
    throw new CrmNotFoundError(CUSTOMER_NOT_FOUND);
  }

  private async require(tenantId: string, scope: CrmDataScope, id: string): Promise<CustomerDetail> {
    if (!isUuid(id)) throw new CrmNotFoundError(CUSTOMER_NOT_FOUND);
    const customer = await this.customers.getCustomer(tenantId, scope, id);
    if (!customer) throw new CrmNotFoundError(CUSTOMER_NOT_FOUND);
    return customer;
  }

  private async assertTaxCodeConfirmed(
    tenantId: string,
    taxCode: string | null,
    confirmed: boolean | undefined,
    excludeId?: string,
  ): Promise<void> {
    if (!taxCode || confirmed === true) return;
    const matches = await this.customers.findByTaxCode(tenantId, taxCode, excludeId);
    if (!matches.length) return;
    const first = matches[0];
    throw new CrmConflictError(
      CRM_DUPLICATE_TAX_CODE,
      `Mã số thuế ${taxCode} đã có ở khách hàng ${first.code} - ${first.name}. Xác nhận nếu vẫn muốn lưu.`,
      { matches },
    );
  }

  private record(request: CreateCustomerRequest | UpdateCustomerRequest, defaultOwner: string): CustomerRecord {
    return {
      name: requiredText(request.name, 300, 'tên khách hàng'),
      taxCode: normalizeTaxCode(request.taxCode),
      address: optionalText(request.address, 500, 'địa chỉ'),
      province: optionalText(request.province, 100, 'tỉnh/thành'),
      region: optionalText(request.region, 100, 'khu vực'),
      industry: optionalText(request.industry, 100, 'ngành'),
      phone: optionalText(request.phone, 50, 'số điện thoại'),
      email: optionalEmail(request.email),
      groupId: optionalId(request.groupId, 'nhóm khách hàng'),
      kind: optionalKindCode(request.kind) ?? DEFAULT_CUSTOMER_KIND,
      creditLimit: optionalMoney(request.creditLimit, 'hạn mức tín dụng'),
      paymentTermDays: optionalInteger(request.paymentTermDays, 0, 365, 'thời hạn thanh toán'),
      note: optionalText(request.note, 2000, 'ghi chú'),
      ownerUserId: optionalId(request.ownerUserId, 'người phụ trách') ?? defaultOwner,
    };
  }
}

function assertCreditChangeAllowed(
  actor: CrmActor,
  next: Pick<CustomerRecord, 'creditLimit' | 'paymentTermDays'>,
  current?: Pick<CustomerDetail, 'creditLimit' | 'paymentTermDays'>,
): void {
  const changed = next.creditLimit !== (current?.creditLimit ?? null) ||
    next.paymentTermDays !== (current?.paymentTermDays ?? null);
  if (changed && !actor.isTenantAdmin && actor.canWriteCustomerCredit !== true) {
    throw new CrmForbiddenError('Bạn không có quyền đổi hạn mức tín dụng hoặc thời hạn thanh toán.');
  }
}

function withDefaults(request: UpdateCustomerRequest, current: CustomerDetail): UpdateCustomerRequest {
  const base: UpdateCustomerRequest = {
    code: current.code,
    version: request.version,
    name: current.name,
    taxCode: current.taxCode,
    address: current.address,
    province: current.province,
    region: current.region,
    industry: current.industry,
    phone: current.phone,
    email: current.email,
    groupId: current.groupId,
    kind: current.kind,
    creditLimit: current.creditLimit,
    paymentTermDays: current.paymentTermDays,
    note: current.note,
    ownerUserId: current.ownerUserId,
  };
  const provided = Object.fromEntries(Object.entries(request).filter(([, value]) => value !== undefined));
  return { ...base, ...provided } as UpdateCustomerRequest;
}

/** `ids` dạng `a,b,c` hoặc lặp tham số; `undefined` khi không lọc theo id. */
function parseIds(raw: unknown): string[] | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const values = (Array.isArray(raw) ? raw : [raw]).flatMap((value) => String(value).split(','));
  const ids = [...new Set(values.map((value) => value.trim().toLowerCase()).filter(isUuid))];
  if (ids.length > CUSTOMER_LOOKUP_LIMIT_MAX) {
    throw new CrmValidationError('TOO_MANY_IDS', `Tra tối đa ${CUSTOMER_LOOKUP_LIMIT_MAX} khách hàng mỗi lần.`);
  }
  return ids;
}

function lookupLimit(raw: unknown, ids: readonly string[] | undefined): number {
  if (raw === undefined || raw === null || raw === '') {
    return ids?.length ? Math.max(ids.length, 1) : CUSTOMER_LOOKUP_LIMIT_DEFAULT;
  }
  const number = Number(raw);
  if (!Number.isInteger(number) || number < 1) {
    throw new CrmValidationError('INVALID_LIMIT', 'Số dòng mỗi trang không hợp lệ.');
  }
  return Math.min(number, CUSTOMER_LOOKUP_LIMIT_MAX);
}

export function contactRecord(request: SaveContactRequest): ContactRecord {
  return {
    fullName: requiredText(request.fullName, 200, 'họ tên người liên hệ'),
    title: optionalText(request.title, 200, 'chức vụ'),
    phone: optionalText(request.phone, 50, 'số điện thoại'),
    email: optionalEmail(request.email),
    note: optionalText(request.note, 1000, 'ghi chú'),
    isPrimary: request.isPrimary === true,
  };
}
