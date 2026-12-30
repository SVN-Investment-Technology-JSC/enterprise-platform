import { randomUUID } from 'node:crypto';
import {
  CONTRACT_LINES_FROM_QUOTE,
  CONTRACT_LINES_MAX,
  CONTRACT_STATUSES,
  CONTRACT_TYPES,
  DEFAULT_VAT_RATE,
  type CompleteContractStepRequest,
  type ContractActionRequest,
  type ContractDetail,
  type ContractLine,
  type ContractListQuery,
  type ContractQuotePreview,
  type ContractSummary,
  type ContractType,
  type CrmPage,
  type CrmStockShortage,
  type ReopenContractStepRequest,
  type SaveContractLineRequest,
  type SaveContractRequest,
  type SavePaymentTermsRequest,
} from '@enterprise-platform/contracts-crm';
import { assertContractTransition, contractDefaultValue, contractLineAmount } from '../domain/contract.js';
import { contractHeaderChanges, contractLineChanges, paymentTermChanges } from '../domain/contract-changes.js';
import { CrmConflictError, CrmError, CrmForbiddenError, CrmNotFoundError, CrmValidationError } from '../domain/crm.error.js';
import {
  isUuid,
  normalizeSearch,
  optionalDate,
  optionalEnum,
  optionalId,
  optionalInteger,
  optionalMoney,
  optionalText,
  requiredText,
} from '../domain/fields.js';
import { decodeCursor, pageLimit, pageNumber, sortParam } from '../domain/pagination.js';
import { parseContractSigner } from '../domain/contract-process.js';
import { assertPaymentTermsBalanced, normalizePaymentTerms } from '../domain/payment-terms.js';
import { assertOwnerInScope } from './crm-access.js';
import type { CrmActor } from './crm-actor.js';
import type { ObjectApprovalService } from './object-approval.service.js';
import { branchOnlyOwner, type CrmDataScope, type CrmDataScopeService } from './data-scope.js';
import type { QuoteStore } from './quote-store.port.js';
import { assertContractStepsDone, type ContractProcessService } from './contract-process.service.js';
import type { ContractLineRecord, ContractRecord, ContractStore } from './contract-store.port.js';
import type { IntegrationDispatcher } from './fulfillment.port.js';
import { flagMissingMaterials, MaterialPresence } from './material-presence.js';
import { boundedNumber } from './price-list.service.js';
import { vietnamToday } from './pricing.service.js';
import type { CatalogMaterial, CatalogReader } from './pricing-store.port.js';
import type { CustomerStore } from './sales-store.port.js';

const CONTRACT_NOT_FOUND = 'Không tìm thấy hợp đồng.';
const AMOUNT_MAX = 1e13;
const QUANTITY_MAX = 999_999_999;

export function requireContractWriter(actor: CrmActor): void {
  if (!actor.canWriteContract) throw new CrmForbiddenError('Bạn không có quyền quản lý hợp đồng.');
}

function revisionOf(value: unknown): number {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1) {
    throw new CrmValidationError('VERSION_REQUIRED', 'Thiếu số lần sửa của hợp đồng; vui lòng tải lại.');
  }
  return number;
}

/**
 * Đổi lỗi thiếu tồn của Kho thành lỗi 409 có số dòng (Q4: giữ tất cả hoặc
 * không, trả danh sách dòng thiếu để người dùng giảm số lượng hoặc chia đợt).
 */
export function shortageError(
  error: CrmError,
  lines: readonly { lineNo: number; materialCode: string }[],
  subject: string,
): CrmError {
  const raw = (error.details?.['shortages'] ?? []) as readonly Partial<CrmStockShortage>[];
  const shortages: CrmStockShortage[] = raw.map((item) => ({
    lineNo: lines.find((line) => line.materialCode === item.materialCode)?.lineNo ?? null,
    materialCode: String(item.materialCode ?? ''),
    warehouseCode: String(item.warehouseCode ?? ''),
    requested: Number(item.requested ?? 0),
    available: Number(item.available ?? 0),
  }));
  const detail = shortages
    .map((item) => `${item.lineNo ? `dòng ${item.lineNo} ` : ''}(${item.materialCode}) cần ${item.requested}, còn ${item.available}`)
    .join('; ');
  return new CrmConflictError(
    'RESERVATION_INSUFFICIENT_STOCK',
    `Không đủ tồn để giữ hàng cho ${subject}, chưa giữ dòng nào: ${detail || error.message}.`,
    { shortages },
  );
}

/**
 * Hợp đồng ba loại, giá khung, đợt thanh toán (T4-02, T4-03, T4-04).
 *
 * - Xem: `crm.read` trong phạm vi dữ liệu (người phụ trách hợp đồng).
 * - Ghi: `crm.contract.write`. Chỉ sửa được hợp đồng Nháp. Dòng hợp đồng là
 *   mặt hàng, giá khung, VAT; số lượng không bắt buộc, không có kho. Hợp đồng
 *   lập từ báo giá giữ đúng dòng của báo giá đã chốt (không đổi dòng được).
 * - Xác nhận: đợt thanh toán phải đủ 100% giá trị (nếu có đợt). Hợp đồng là
 *   giấy tờ nên không giữ hàng ở Kho; đơn bán lập từ hợp đồng tự giữ hàng khi
 *   xác nhận. Hợp đồng cũ đã giữ hàng trước đây vẫn được đơn dùng phần giữ, và
 *   phần giữ đó vẫn được nhả khi huỷ, hết hạn.
 * - Huỷ: chưa có đơn đã giao; nhả mọi phần đang giữ (hợp đồng cũ). Hoàn thành
 *   (đóng tay khi chưa có sổ công nợ), thanh lý (pháp chế xác nhận).
 */
export class ContractService {
  /** Kiểm vật tư của dòng còn trong Kho không (theo lô, cache ngắn; Kho không trả lời thì không đánh dấu). */
  private readonly presence: MaterialPresence;

  constructor(
    private readonly contracts: ContractStore,
    private readonly customers: Pick<CustomerStore, 'getCustomer'>,
    private readonly catalog: CatalogReader,
    private readonly scopes: Pick<CrmDataScopeService, 'resolve' | 'access' | 'listAccess' | 'assertNotBranchOnly'>,
    private readonly dispatcher: IntegrationDispatcher,
    private readonly now: () => Date = () => new Date(),
    /** Đọc báo giá trong phạm vi dữ liệu khi lập hợp đồng gắn báo giá. */
    private readonly quotes?: Pick<QuoteStore, 'getQuote'>,
    /** Duyệt hợp đồng theo Quy trình duyệt của Kinh doanh; rỗng thì hợp đồng không qua duyệt như trước. */
    private readonly approvals?: ObjectApprovalService,
    /** Bước chuẩn bị hợp đồng, người ký theo cấu hình công ty; rỗng thì không áp dụng. */
    private readonly process?: ContractProcessService,
  ) {
    this.presence = new MaterialPresence(catalog);
  }

  private today(): string {
    return vietnamToday(this.now());
  }

  async list(actor: CrmActor, query: ContractListQuery): Promise<CrmPage<ContractSummary>> {
    // Màn danh sách xin thêm hợp đồng của nhánh (`includeBranch`, khu vực `crm.order`); ô chọn hợp đồng thì không.
    const { read: scope } = await this.scopes.listAccess(actor, 'crm.order', query.includeBranch);
    const within = optionalInteger(query.expiringWithinDays, 0, 3650, 'số ngày sắp hết hạn');
    const today = this.today();
    return this.contracts.listContracts(actor.tenantId, scope, {
      q: normalizeSearch(query.q),
      status: optionalEnum(query.status, CONTRACT_STATUSES, 'trạng thái'),
      type: optionalEnum(query.type, CONTRACT_TYPES, 'loại hợp đồng'),
      customerId: optionalId(query.customerId, 'khách hàng') ?? undefined,
      ownerUserId: optionalId(query.ownerUserId, 'người phụ trách') ?? undefined,
      expiring: within === null ? undefined : { today, until: addDays(today, within) },
      cursor: decodeCursor(query.cursor),
      page: pageNumber(query.page),
      sort: sortParam(query.sort),
      limit: pageLimit(query.limit),
    });
  }

  /** Chi tiết cho màn xem (`GET contracts/:id`): mở theo nhánh `crm.order`; ngoài phạm vi ghi gắn `readOnly`. */
  async view(actor: CrmActor, id: string): Promise<ContractDetail> {
    if (!isUuid(id)) throw new CrmNotFoundError(CONTRACT_NOT_FOUND);
    const access = await this.scopes.access(actor, 'crm.order');
    const detail = await this.contracts.getContract(actor.tenantId, access.read, id);
    if (!detail) throw new CrmNotFoundError(CONTRACT_NOT_FOUND);
    const shown = await this.withApproval(actor, await this.withMaterialFlags(actor.tenantId, detail));
    return this.withProcess(actor, branchOnlyOwner(access, detail.ownerUserId) ? { ...shown, readOnly: true } : shown);
  }

  /**
   * Hợp đồng trong phạm vi ghi — mọi lệnh ghi đọc qua đây (và đọc lại sau khi ghi); không mở theo nhánh. Hợp đồng chỉ
   * thấy nhờ phạm vi nhánh thì 403, không thấy thì 404.
   */
  async get(actor: CrmActor, id: string): Promise<ContractDetail> {
    if (!isUuid(id)) throw new CrmNotFoundError(CONTRACT_NOT_FOUND);
    const scope = await this.scopes.resolve(actor);
    const detail = await this.contracts.getContract(actor.tenantId, scope, id);
    if (!detail) {
      await this.scopes.assertNotBranchOnly(actor, 'crm.order', (read) => this.contracts.getContract(actor.tenantId, read, id));
      throw new CrmNotFoundError(CONTRACT_NOT_FOUND);
    }
    return this.withProcess(actor, await this.withApproval(actor, await this.withMaterialFlags(actor.tenantId, detail)));
  }

  private async withProcess(actor: CrmActor, detail: ContractDetail): Promise<ContractDetail> {
    return this.process ? this.process.decorate(actor, detail) : detail;
  }

  /**
   * Đánh dấu xong một bước. Đọc theo phạm vi xem: người được giao bước (kế toán, pháp chế) không cần quyền ghi hợp đồng;
   * quyền làm bước kiểm ở `ContractProcessService`.
   */
  async completeStep(actor: CrmActor, id: string, stepId: string, request: CompleteContractStepRequest): Promise<ContractDetail> {
    if (!this.process) throw new CrmNotFoundError();
    await this.process.complete(actor, await this.view(actor, id), stepId, request?.note);
    return this.view(actor, id);
  }

  /** Mở lại bước đã xong (phải ghi lý do). */
  async reopenStep(actor: CrmActor, id: string, stepId: string, request: ReopenContractStepRequest): Promise<ContractDetail> {
    if (!this.process) throw new CrmNotFoundError();
    await this.process.reopen(actor, await this.view(actor, id), stepId, request?.reason, () => this.invalidateApproval(actor, id));
    return this.view(actor, id);
  }

  /** Kèm tình trạng duyệt (Quy trình duyệt của Kinh doanh); lỗi đọc không chặn màn hợp đồng. */
  private async withApproval(actor: CrmActor, detail: ContractDetail): Promise<ContractDetail> {
    if (!this.approvals) return detail;
    const approval = await this.approvals
      .info(actor.tenantId, 'CONTRACT', detail.id, { objectStatus: detail.status, canWrite: actor.canWriteContract && !detail.readOnly })
      .catch(() => null);
    return { ...detail, approval };
  }

  /** Trình duyệt hợp đồng Nháp theo luồng duyệt Hoạt động (quyền ghi hợp đồng). */
  async submitApproval(actor: CrmActor, id: string): Promise<ContractDetail> {
    requireContractWriter(actor);
    if (!this.approvals) throw new CrmConflictError('NO_APPROVAL_FLOW', 'Chưa có quy trình duyệt đang hoạt động cho hợp đồng.');
    const current = await this.get(actor, id);
    if (current.status !== 'DRAFT') throw new CrmConflictError('CONTRACT_NOT_DRAFT', 'Chỉ trình duyệt được hợp đồng ở trạng thái Nháp.');
    assertPaymentTermsBalanced(current.paymentTerms, current.value);
    assertContractStepsDone(current, ['SUBMIT'], 'trình duyệt');
    await this.approvals.submit(actor, 'CONTRACT', { id: current.id, code: current.code });
    return this.get(actor, id);
  }

  /** Thu hồi lần trình duyệt đang chờ. */
  async withdrawApproval(actor: CrmActor, id: string): Promise<ContractDetail> {
    requireContractWriter(actor);
    const current = await this.get(actor, id);
    await this.approvals?.withdraw(actor, 'CONTRACT', current.id);
    return this.get(actor, id);
  }

  /** Đánh dấu dòng dùng vật tư đã bị xoá khỏi Kho (`materialMissing`); Kho không trả lời thì giữ nguyên. */
  private async withMaterialFlags(tenantId: string, detail: ContractDetail): Promise<ContractDetail> {
    if (!detail.lines.length) return detail;
    const missing = await this.presence.missing(tenantId, detail.lines);
    return missing.size ? { ...detail, lines: flagMissingMaterials(detail.lines, missing) } : detail;
  }

  async create(actor: CrmActor, request: SaveContractRequest): Promise<ContractDetail> {
    requireContractWriter(actor);
    const scope = await this.scopes.resolve(actor);
    const quoteId = optionalId(request?.quoteId, 'báo giá');
    // Gắn báo giá: người lập phải xem được báo giá trong phạm vi dữ liệu; chưa chọn khách thì lấy khách của báo giá.
    const quote = quoteId ? await this.readableQuote(actor, scope, quoteId) : undefined;
    const customerId = optionalId(request?.customerId, 'khách hàng') ?? quote?.customerId ?? null;
    if (!customerId) throw new CrmValidationError('CUSTOMER_REQUIRED', 'Vui lòng chọn khách hàng.');
    const customer = await this.customers.getCustomer(actor.tenantId, scope, customerId);
    if (!customer) throw new CrmNotFoundError('Không tìm thấy khách hàng.');
    const type = contractType(request?.type);
    if (quote) {
      // Dòng luôn lấy từ phiên bản khách chấp nhận (bỏ qua `lines` gửi kèm) để hợp đồng khớp đúng báo giá; store khoá
      // báo giá rồi kiểm lại điều kiện gắn trong cùng transaction.
      const record = this.record(request, type, customerId, [], actor.userId);
      assertOwnerInScope(scope, record.ownerUserId);
      const value = optionalMoney(request?.value, 'giá trị hợp đồng');
      const id = await this.contracts.createContractFromQuote(actor.tenantId, quote.id, { ...record, value }, actor.userId);
      return this.get(actor, id);
    }
    const lines = await this.buildLines(actor.tenantId, request?.lines ?? []);
    const record = this.record(request, type, customerId, lines, actor.userId);
    assertOwnerInScope(scope, record.ownerUserId);
    const id = await this.contracts.createContract(actor.tenantId, record, lines, actor.userId);
    return this.get(actor, id);
  }

  /**
   * Xem trước dòng, giá trị hợp đồng sẽ lấy từ báo giá (form "Lập hợp đồng"). Cùng quyền với lập hợp đồng và báo giá
   * phải trong phạm vi dữ liệu; báo giá không gắn được thì 409 kèm lý do.
   */
  async quotePreview(actor: CrmActor, quoteId: string): Promise<ContractQuotePreview> {
    requireContractWriter(actor);
    const scope = await this.scopes.resolve(actor);
    const quote = await this.readableQuote(actor, scope, quoteId);
    return this.contracts.quoteContractPreview(actor.tenantId, quote.id);
  }

  /** Báo giá người lập xem được (phạm vi dữ liệu như màn Báo giá); ngoài phạm vi coi như không có. */
  private async readableQuote(actor: CrmActor, scope: CrmDataScope, quoteId: string): Promise<{ id: string; customerId: string }> {
    const quote = isUuid(quoteId) && this.quotes ? await this.quotes.getQuote(actor.tenantId, scope, quoteId.toLowerCase()) : undefined;
    if (!quote) throw new CrmNotFoundError('Không tìm thấy báo giá.');
    return { id: quote.id, customerId: quote.customerId };
  }

  async update(actor: CrmActor, id: string, request: Partial<SaveContractRequest>): Promise<ContractDetail> {
    requireContractWriter(actor);
    const current = await this.get(actor, id);
    const revision = this.expect(current, request?.revision);
    if (current.status !== 'DRAFT') {
      throw new CrmConflictError('CONTRACT_NOT_EDITABLE', 'Chỉ sửa được hợp đồng ở trạng thái Nháp.');
    }
    const quoteId = optionalId(request?.quoteId, 'báo giá');
    if (quoteId && quoteId !== current.quoteId?.toLowerCase()) {
      throw new CrmValidationError('QUOTE_LINK_CREATE_ONLY', 'Chỉ gắn được báo giá khi lập hợp đồng mới.');
    }
    const scope = await this.scopes.resolve(actor);
    const customerId = optionalId(request?.customerId, 'khách hàng') ?? current.customerId;
    let customerName = current.customerName;
    if (customerId !== current.customerId) {
      const customer = await this.customers.getCustomer(actor.tenantId, scope, customerId);
      if (!customer) throw new CrmNotFoundError('Không tìm thấy khách hàng.');
      customerName = customer.name;
    }
    const type = request?.type === undefined ? current.type : contractType(request.type);
    if (request?.lines !== undefined && current.quoteId) {
      // Hợp đồng lập từ báo giá: dòng theo đúng báo giá khách đã chốt để báo giá, hợp đồng, đơn bán khớp nhau.
      throw new CrmConflictError(
        CONTRACT_LINES_FROM_QUOTE,
        'Mặt hàng của hợp đồng lập từ báo giá được giữ theo báo giá đã chốt; muốn đổi thì sửa báo giá rồi lập lại hợp đồng.',
      );
    }
    const lines =
      request?.lines === undefined
        ? current.lines.map((line) => ({ ...line }))
        : await this.buildLines(actor.tenantId, request.lines, current.lines);
    // Trường không gửi thì giữ giá trị đang có; đổi dòng mà không gửi giá trị thì tính lại từ dòng.
    const keep = <K extends keyof SaveContractRequest & keyof ContractDetail>(key: K) =>
      request?.[key] === undefined ? current[key] : request[key];
    const record = this.record(
      {
        title: keep('title'),
        signedDate: keep('signedDate'),
        validFrom: keep('validFrom'),
        validTo: keep('validTo'),
        value: request?.value === undefined ? (request?.lines === undefined ? current.value : null) : request.value,
        warrantyMonths: keep('warrantyMonths'),
        warehouseCode: keep('warehouseCode'),
        ownerUserId: keep('ownerUserId'),
        note: keep('note'),
      } as Partial<SaveContractRequest>,
      type,
      customerId,
      lines,
      current.ownerUserId,
    );
    assertOwnerInScope(scope, record.ownerUserId);
    // Giá trị đổi: số tiền của đợt nhập phần trăm tính lại; kiểm tổng để tới lúc xác nhận.
    const terms =
      record.value !== current.value && current.paymentTerms.length
        ? normalizePaymentTerms(
            current.paymentTerms.map((term) => ({
              name: term.name,
              percent: term.percent,
              amount: term.percent === null ? term.amount : null,
              condition: term.condition,
              dueDate: term.dueDate,
              dueDays: term.dueDays,
              note: term.note,
            })),
            record.value,
            false,
          )
        : undefined;
    const changes = [
      ...contractHeaderChanges(current, { ...record, customerName }),
      ...(request?.lines === undefined ? [] : contractLineChanges(current.lines, lines)),
    ];
    await this.invalidateApproval(actor, id);
    const reset = await this.resetSteps(actor);
    await this.contracts.updateContract(
      actor.tenantId,
      id,
      revision,
      record,
      request?.lines === undefined ? undefined : lines,
      terms,
      actor.userId,
      changes,
      ...reset,
    );
    return this.get(actor, id);
  }

  async savePaymentTerms(actor: CrmActor, id: string, request: SavePaymentTermsRequest): Promise<ContractDetail> {
    requireContractWriter(actor);
    const current = await this.get(actor, id);
    const revision = this.expect(current, request?.revision);
    if (current.status !== 'DRAFT') {
      throw new CrmConflictError('CONTRACT_NOT_EDITABLE', 'Chỉ sửa đợt thanh toán của hợp đồng ở trạng thái Nháp.');
    }
    const terms = normalizePaymentTerms(request?.terms, current.value);
    await this.invalidateApproval(actor, id);
    const changes = paymentTermChanges(current.paymentTerms, terms);
    await this.contracts.savePaymentTerms(actor.tenantId, id, revision, terms, actor.userId, changes, ...(await this.resetSteps(actor)));
    return this.get(actor, id);
  }

  /**
   * Đang chờ duyệt thì chặn sửa; đã duyệt rồi mà sửa thì lần duyệt hết hiệu lực (phải trình lại). Gọi sau khi dữ liệu
   * đã hợp lệ, ngay trước khi ghi: nhập sai không được làm mất lần duyệt.
   */
  private async invalidateApproval(actor: CrmActor, id: string): Promise<void> {
    await this.approvals?.onEdit(actor.tenantId, 'CONTRACT', id);
  }

  /** Tham số thêm cho lệnh ghi: các bước phải làm lại, xoá trong cùng transaction với lần sửa. */
  private async resetSteps(actor: CrmActor): Promise<[] | [string[]]> {
    const ids = (await this.process?.resetStepIds(actor.tenantId)) ?? [];
    return ids.length ? [ids] : [];
  }

  /** Nháp → Hiệu lực (T4-04): kiểm thời hạn, đợt thanh toán rồi ghi. Không giữ hàng ở Kho (việc của đơn bán). */
  async confirm(actor: CrmActor, id: string, request: ContractActionRequest): Promise<ContractDetail> {
    requireContractWriter(actor);
    const current = await this.get(actor, id);
    const revision = this.expect(current, request?.revision);
    assertContractTransition(current.status, 'ACTIVE');
    // Có luồng duyệt Hoạt động: chỉ xác nhận được khi lần trình duyệt đã xong.
    await this.approvals?.assertConfirmable(actor.tenantId, 'CONTRACT', id);
    const today = this.today();
    if (current.validTo && current.validTo < today) {
      throw new CrmConflictError('CONTRACT_EXPIRED', 'Hợp đồng đã quá ngày kết thúc; vui lòng sửa thời hạn trước khi xác nhận.');
    }
    assertPaymentTermsBalanced(current.paymentTerms, current.value);
    assertContractStepsDone(current, ['SUBMIT', 'CONFIRM'], 'xác nhận hợp đồng');
    const signer = parseContractSigner(current.signerMode ?? 'OFF', request?.signer);
    const requiredSteps = (current.processSteps ?? []).filter((step) => step.gate !== 'NONE');
    // Ngày ký ghi lúc xác nhận: người dùng chọn; không chọn thì giữ ngày đã nhập, chưa có thì hôm nay.
    const signedDate = optionalDate(request?.signedDate, 'ngày ký') ?? current.signedDate ?? today;
    const extra = signer || requiredSteps.length ? [{ signer, requiredSteps }] as const : ([] as const);
    await this.contracts.confirm(actor.tenantId, id, revision, null, actor.userId, signedDate, ...extra);
    return this.get(actor, id);
  }

  async cancel(actor: CrmActor, id: string, request: ContractActionRequest): Promise<ContractDetail> {
    requireContractWriter(actor);
    const current = await this.get(actor, id);
    const revision = this.expect(current, request?.revision);
    assertContractTransition(current.status, 'CANCELLED');
    const reason = requiredReason(request?.reason, 'Phải ghi lý do huỷ hợp đồng.');
    if (current.status === 'ACTIVE' && (await this.contracts.hasDeliveredOrders(actor.tenantId, id))) {
      throw new CrmConflictError('CONTRACT_HAS_DELIVERIES', 'Hợp đồng đã có đơn giao hàng, không huỷ được.');
    }
    await this.contracts.transition(actor.tenantId, id, revision, { from: current.status, to: 'CANCELLED', action: 'cancel', reason }, actor.userId);
    // Nhả phần giữ ngay sau khi ghi; lỗi để job gửi lại.
    await this.dispatcher.dispatch(actor.tenantId).catch(() => undefined);
    return this.get(actor, id);
  }

  /** Hiệu lực → Hoàn thành. Chưa có sổ công nợ (GĐ5) nên đóng tay, cần lý do. */
  async complete(actor: CrmActor, id: string, request: ContractActionRequest): Promise<ContractDetail> {
    return this.close(actor, id, request, 'COMPLETED', 'complete', 'Phải ghi lý do hoàn thành hợp đồng.');
  }

  /** Hoàn thành, Hết hạn → Đã thanh lý (pháp chế xác nhận). */
  async liquidate(actor: CrmActor, id: string, request: ContractActionRequest): Promise<ContractDetail> {
    return this.close(actor, id, request, 'LIQUIDATED', 'liquidate', 'Phải ghi nội dung xác nhận thanh lý.');
  }

  private async close(
    actor: CrmActor,
    id: string,
    request: ContractActionRequest,
    to: 'COMPLETED' | 'LIQUIDATED',
    action: string,
    reasonMessage: string,
  ): Promise<ContractDetail> {
    requireContractWriter(actor);
    const current = await this.get(actor, id);
    const revision = this.expect(current, request?.revision);
    assertContractTransition(current.status, to);
    const reason = requiredReason(request?.reason, reasonMessage);
    await this.contracts.transition(actor.tenantId, id, revision, { from: current.status, to, action, reason }, actor.userId);
    return this.get(actor, id);
  }

  private expect(current: ContractDetail, value: unknown): number {
    const revision = revisionOf(value);
    if (revision !== current.revision) {
      throw new CrmConflictError('STALE_VERSION', 'Hợp đồng vừa được người khác cập nhật. Vui lòng tải lại rồi thao tác lại.');
    }
    return revision;
  }

  private record(
    request: Partial<SaveContractRequest> | undefined,
    type: ContractType,
    customerId: string,
    lines: readonly ContractLineRecord[],
    defaultOwner: string,
  ): ContractRecord {
    const validFrom = optionalDate(request?.validFrom, 'ngày hiệu lực');
    if (!validFrom) throw new CrmValidationError('VALID_FROM_REQUIRED', 'Vui lòng nhập ngày bắt đầu hiệu lực.');
    const validTo = optionalDate(request?.validTo, 'ngày kết thúc');
    if (validTo && validTo < validFrom) {
      throw new CrmValidationError('INVALID_VALIDITY', 'Ngày kết thúc phải sau ngày bắt đầu hiệu lực.');
    }
    const value = optionalMoney(request?.value, 'giá trị hợp đồng') ?? contractDefaultValue(lines);
    const warehouse = optionalText(request?.warehouseCode, 50, 'mã kho');
    return {
      type,
      customerId,
      title: requiredText(request?.title, 300, 'tên hợp đồng'),
      signedDate: optionalDate(request?.signedDate, 'ngày ký'),
      validFrom,
      validTo,
      value,
      warrantyMonths: optionalInteger(request?.warrantyMonths, 0, 600, 'số tháng bảo hành'),
      warehouseCode: warehouse ? warehouse.toUpperCase() : null,
      ownerUserId: optionalId(request?.ownerUserId, 'người phụ trách') ?? defaultOwner,
      note: optionalText(request?.note, 4000, 'ghi chú'),
    };
  }

  /**
   * Dòng giá khung: mặt hàng phải có trong danh mục Kho; số lượng không bắt buộc với mọi loại hợp đồng. Kho gửi kèm
   * (client cũ) bị bỏ qua: hợp đồng không giữ hàng.
   */
  private async buildLines(
    tenantId: string,
    raw: readonly SaveContractLineRequest[] | unknown,
    /** Dòng đang có của hợp đồng (khi sửa): dòng đã bị đánh dấu mất vật tư giữ nguyên bản chụp để sửa được dòng khác. */
    previous: readonly ContractLine[] = [],
  ): Promise<ContractLineRecord[]> {
    if (!Array.isArray(raw)) throw new CrmValidationError('INVALID_LINES', 'Danh sách dòng hợp đồng không hợp lệ.');
    if (raw.length > CONTRACT_LINES_MAX) {
      throw new CrmValidationError('TOO_MANY_LINES', `Hợp đồng tối đa ${CONTRACT_LINES_MAX} dòng.`);
    }
    const requests = raw as SaveContractLineRequest[];
    const ids = [...new Set(requests.map((line) => (isUuid(line?.materialId) ? line.materialId.toLowerCase() : '')).filter(Boolean))];
    const known = ids.length ? await this.catalog.materials(tenantId, ids) : new Map();
    const seen = new Set<string>();
    const discounts = new Map(previous.map((line) => [`${line.materialId}|${line.unit.toLowerCase()}`, line.discountPercent]));
    return requests.map((line, index): ContractLineRecord => {
      const fail = (message: string) => new CrmValidationError('INVALID_LINE', `Dòng ${index + 1}: ${message}`, { line: index + 1 });
      if (!isUuid(line?.materialId)) throw fail('vui lòng chọn mặt hàng.');
      const material = known.get(line.materialId.toLowerCase()) ?? retainedMaterial(previous, line.materialId);
      if (!material) throw fail('mặt hàng không có trong danh mục Kho.');
      let unit: string;
      let quantity: number | null;
      let unitPrice: number;
      let vatRate: number;
      let discount: number | undefined;
      try {
        unit = line.unit ? requiredText(line.unit, 50, 'đơn vị tính') : (material.unit ?? '');
        if (!unit) throw new CrmValidationError('UNIT_REQUIRED', 'Vui lòng nhập đơn vị tính.');
        quantity =
          line.quantity === undefined || line.quantity === null || (line.quantity as unknown) === ''
            ? null
            : boundedNumber(line.quantity, 0, QUANTITY_MAX, 'số lượng', 3);
        if (quantity !== null && quantity <= 0) throw new CrmValidationError('INVALID_QUANTITY', 'Số lượng phải lớn hơn 0.');
        unitPrice = boundedNumber(line.unitPrice, 0, AMOUNT_MAX, 'giá khung', 2);
        vatRate = line.vatRate === undefined || line.vatRate === null ? DEFAULT_VAT_RATE : boundedNumber(line.vatRate, 0, 100, 'thuế suất', 2);
        if (line.discountPercent !== undefined && line.discountPercent !== null) {
          discount = boundedNumber(line.discountPercent, 0, 100, 'chiết khấu', 4);
          if (discount === 100) throw new CrmValidationError('INVALID_DISCOUNT', 'Chiết khấu phải nhỏ hơn 100%.');
        }
      } catch (error) {
        if (error instanceof CrmValidationError) throw fail(error.message.charAt(0).toLowerCase() + error.message.slice(1));
        throw error;
      }
      const kind = material.kind ?? 'STOCK';
      // Một mặt hàng, đơn vị một giá khung: engine giá tìm giá hợp đồng theo mặt hàng và đơn vị.
      const key = `${material.id}|${unit.toLowerCase()}`;
      if (seen.has(key)) throw fail('mặt hàng và đơn vị đã có ở dòng khác.');
      seen.add(key);
      return {
        id: randomUUID(),
        lineNo: index + 1,
        materialId: material.id,
        materialCode: material.code,
        materialName: material.name,
        unit,
        materialKind: kind,
        quantity,
        unitPrice,
        vatRate,
        // Client cũ không gửi chiết khấu: giữ giá trị đang có của dòng.
        discountPercent: discount ?? discounts.get(key) ?? 0,
        lineAmount: contractLineAmount(quantity, unitPrice),
        note: optionalText(line.note, 1000, 'ghi chú dòng'),
        warehouseCode: null,
      };
    });
  }
}

/** Bản chụp mặt hàng của dòng đã bị đánh dấu mất vật tư (Kho không còn), để dòng đi qua lần lưu như cũ. */
function retainedMaterial(previous: readonly ContractLine[], materialId: string): CatalogMaterial | undefined {
  const own = previous.find((line) => line.materialId === materialId.toLowerCase() && line.materialMissing === true);
  if (!own) return undefined;
  return { id: own.materialId, code: own.materialCode, name: own.materialName, unit: own.unit, kind: own.materialKind, category: null };
}

function contractType(value: unknown): ContractType {
  const type = optionalEnum(value, CONTRACT_TYPES, 'loại hợp đồng');
  if (!type) throw new CrmValidationError('TYPE_REQUIRED', 'Vui lòng chọn loại hợp đồng.');
  return type;
}

function requiredReason(value: unknown, message: string): string {
  const reason = optionalText(value, 2000, 'lý do');
  if (!reason) throw new CrmValidationError('REASON_REQUIRED', message);
  return reason;
}

function addDays(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

