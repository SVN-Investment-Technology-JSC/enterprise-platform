import { randomBytes, randomUUID } from 'node:crypto';
import {
  QUOTE_DEFAULT_VALIDITY_DAYS,
  partsTotal,
  type QuoteChangesRequest,
  type QuotePriceParts,
  type QuoteNoteRequest,
  type NewQuoteReview,
  QUOTE_FREE_LINE_ID_PREFIX,
  QUOTE_FREE_LINE_NAME_MAX,
  isQuoteFreeMaterialId,
  normalizeHiddenLineColumns,
  type QuoteLineColumn,
  QUOTE_LINES_INVALID_CODE,
  QUOTE_FEES_MAX,
  DEFAULT_QUOTE_PRICE_HISTORY_VISIBILITY,
  QUOTE_LINE_ORDER_INVALID_CODE,
  QUOTE_LINE_POSITION_INVALID_CODE,
  QUOTE_LINES_MAX,
  QUOTE_STATUS_LABELS,
  QUOTE_STATUSES,
  quoteDeepLink,
  sellerFromOrganization,
  type CreateQuoteRequest,
  CATALOG_MATERIAL_KINDS,
  type CatalogMaterialKind,
  type CrmCatalogPage,
  type CrmPage,
  type QuoteApprovalReason,
  type QuoteComparison,
  type QuoteAdjustmentMode,
  type QuoteDecisionRequest,
  type QuoteCustomFields,
  type QuoteExtraField,
  type QuoteFee,
  type QuoteOrderAmountInput,
  type QuoteTemplate,
  type QuoteType,
  type QuoteDetail,
  type QuoteListQuery,
  type QuoteRevisionRequest,
  type QuoteShipping,
  type QuotePriceHistory,
  type QuotePriceHistoryItem,
  type QuoteStatus,
  type QuoteSummary,
  type QuoteVersion,
  type AddQuoteLinesRequest,
  type QuoteLineError,
  type SaveQuoteLineRequest,
  type UpdateQuoteVersionRequest,
  QUOTE_LINE_DEVICE_TEXT_MAX,
  type QuoteExternalInboundItem,
} from '@enterprise-platform/contracts-crm';
import { CrmConflictError, CrmForbiddenError, CrmNotFoundError, CrmValidationError } from '../domain/crm.error.js';
import { isUuid, normalizeSearch, optionalDate, optionalEnum, optionalId, optionalText, requiredText } from '../domain/fields.js';
import { decodeCursor, pageLimit, pageNumber, sortParam } from '../domain/pagination.js';
import { priceQuote, type PricingLineInput } from '../domain/pricing-engine.js';
import { assertCustomerTransition, assertQuoteTransition, planQuoteEdit, type QuoteEditPlan } from '../domain/quote.js';
import { evaluateQuoteApproval, quoteRoleTier } from '../domain/quote-approval-policy.js';
import { normalizeManualQuoteCode } from '../domain/quote-code.js';
import { applyQuoteAdjustments } from '../domain/quote-totals.js';
import { compareQuoteVersions, costLine, isCostMissing, quoteTotals } from '../domain/quote-version.js';
import { computeNearestSuperiorUserIds } from '../domain/reporting-line.js';
import { assertOwnerInScope, canViewQuoteCost, requireSalesWriter } from './crm-access.js';
import type { OpportunityService } from './opportunity.service.js';
import type { PlanSubmissionCheck, QuoteBusinessPlans } from './business-plan.service.js';
import type { AwaitingApprovalReader } from './crm-task.service.js';
import type { PlanAttachment } from './business-plan-store.port.js';
import type { CrmActor } from './crm-actor.js';
import { reviewNote, reviewRows } from '../domain/quote-review.js';
import { branchOnlyOwner, type CrmDataScopeService } from './data-scope.js';
import type { ReportingLineReader } from './organization-scope.port.js';
import { boundedNumber, priceListRequired, requireSelectablePriceList } from './price-list.service.js';
import { vietnamToday } from './pricing.service.js';
import type { CatalogMaterial, CatalogReader, PricingStore } from './pricing-store.port.js';
import type {
  ApprovalLinks,
  EditableQuote,
  NewQuoteRecord,
  QuoteFormInput,
  QuoteLineRecord,
  QuoteOrganizationInput,
  QuoteSettingsStore,
  QuoteStore,
  QuoteVersionRef,
  QuoteVersionWrite,
} from './quote-store.port.js';
import type { QuoteFormStore } from './quote-form-store.port.js';
import type { SalesOrganizationReader } from './sales-organization-store.port.js';
import { pickSalesOrganization, quoteSellerOf } from './sales-organization.service.js';
import { applyCustomFields } from '../domain/custom-fields.js';
import { applyExtraFields, cleanText } from '../domain/extra-fields.js';
import {
  applyLineColumnOrder,
  applyLineCells,
  applyLineColumns,
  pruneLineCells,
  remapLineCells,
  savedColumnsToLineColumns,
  parseStoredSavedColumns,
  quoteSavedColumnsSettingKey,
  type LineCellValues,
} from '../domain/line-extras.js';
import { savedFieldsToExtras } from '../domain/saved-fields.js';
import { parseStoredSavedLayout, quoteSavedLayoutSettingKey, savedLayoutToQuote } from '../domain/saved-layout.js';
import type { CustomerStore, OpportunityStore } from './sales-store.port.js';

const QUOTE_NOT_FOUND = 'Không tìm thấy báo giá.';
const QUANTITY_MAX = 999_999_999;
const AMOUNT_MAX = 1e13;
const CATALOG_SEARCH_LIMIT = 30;

/** Phần sửa một phiên bản trước khi tính giá: dòng và trường theo mẫu do người dùng nhập. */
export type QuoteChange = Omit<QuoteVersionWrite, 'pricedOn' | 'totals' | 'lines' | 'form'> & {
  lines: LineDraft[];
  form: QuoteFormInput;
};

/** Dòng trước khi tính giá: phần người dùng nhập cộng bản chụp danh mục. */
export interface LineDraft {
  readonly id: string;
  readonly materialId: string;
  readonly materialCode: string;
  readonly materialName: string;
  readonly unit: string;
  readonly materialKind: string;
  readonly category: string | null;
  readonly quantity: number;
  readonly overrideUnitPrice: number | null;
  readonly overrideDiscountPercent: number | null;
  /** Thuế suất sửa tay (%); rỗng là theo bảng giá hoặc hợp đồng. */
  readonly overrideVatRate: number | null;
  /** Giá vốn đã biết ở lần tính trước, dùng khi danh mục không còn mặt hàng. */
  readonly previousUnitCost: number | null;
  /** Thiết bị của dòng (Testinghub); rỗng là dòng không gắn thiết bị. */
  readonly plantName: string | null;
  readonly voltageKv: number | null;
  readonly deviceName: string | null;
}

type LineDevice = Pick<LineDraft, 'plantName' | 'voltageKv' | 'deviceName'>;
const NO_DEVICE: LineDevice = { plantName: null, voltageKv: null, deviceName: null };

/** Cờ trên query string: `true`, `1` là bật. */
function flagOf(value: unknown): boolean {
  return value === true || value === 'true' || value === '1';
}

function canCoach(actor: CrmActor): boolean {
  return actor.isTenantAdmin || actor.canManage || actor.canApproveQuote;
}

export function requireQuoteWriter(actor: CrmActor): void {
  if (!actor.canWriteQuote) throw new CrmForbiddenError('Bạn không có quyền lập báo giá.');
}

export function requireQuoteApprover(actor: CrmActor): void {
  if (!actor.canApproveQuote) throw new CrmForbiddenError('Bạn không có quyền duyệt báo giá.');
}

function addDays(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function revisionOf(value: unknown): number {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1) {
    throw new CrmValidationError('VERSION_REQUIRED', 'Thiếu số lần sửa của phiên bản; vui lòng tải lại báo giá.');
  }
  return number;
}

/** `kind=STOCK,SERVICE` gửi lên: giữ nhóm hợp lệ; rỗng là mọi nhóm. */
function catalogKindsOf(value: unknown): CatalogMaterialKind[] | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const kinds = CATALOG_MATERIAL_KINDS.filter((kind) => value.split(',').map((part) => part.trim().toUpperCase()).includes(kind));
  return kinds.length ? kinds : undefined;
}

function versionNoOf(value: unknown): number {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1) throw new CrmNotFoundError('Không tìm thấy phiên bản báo giá.');
  return number;
}

function optionalReason(value: unknown, label: string): string | null {
  return optionalText(value, 2000, label);
}

/**
 * Báo giá theo phiên bản (T3-08, T3-09, T3-11, T3-12).
 *
 * - Mỗi lần sửa dòng, phí vận chuyển, ngày tính giá: tính lại cả phiên bản bằng
 *   engine giá (bảng giá, chính sách đang hiệu lực) và giá vốn bình quân hiện
 *   tại của Kho (`CatalogReader`).
 * - Sửa phiên bản Đã duyệt, Đã gửi khách, Từ chối duyệt sinh phiên bản mới ở
 *   Nháp; sửa phiên bản cũ trả 409 "Phiên bản cũ chỉ đọc".
 * - Gửi duyệt: không vượt ngưỡng thì Đã duyệt ngay; vượt thì Chờ duyệt, duyệt
 *   qua Quy trình (`crm_quote`) hoặc trực tiếp trong Bán hàng theo cách duyệt
 *   cấu hình ở `approval_bindings`.
 *
 * Quyền: lập, sửa, gửi cần `crm.quote.write`; duyệt cần `crm.quote.approve` và
 * không tự duyệt báo giá mình gửi. Báo giá ngoài phạm vi dữ liệu trả 404.
 */
export class QuoteService {
  constructor(
    private readonly quotes: QuoteStore,
    private readonly settings: QuoteSettingsStore,
    private readonly pricing: PricingStore,
    private readonly catalog: CatalogReader,
    private readonly customers: Pick<CustomerStore, 'getCustomer'>,
    private readonly opportunities: Pick<OpportunityStore, 'getOpportunity' | 'createOpportunityWithQuote'>,
    private readonly scopes: Pick<CrmDataScopeService, 'resolve' | 'access' | 'listAccess' | 'assertNotBranchOnly'>,
    private readonly links: ApprovalLinks,
    private readonly reportingLines: ReportingLineReader,
    private readonly now: () => Date = () => new Date(),
    /** Phương án kinh doanh (GĐ D); rỗng thì báo giá chạy như trước khi có PAKD. */
    private readonly plans?: QuoteBusinessPlans,
    /** Mẫu, loại, mã báo giá (GĐI); rỗng thì báo giá chạy như phase 1 (theo dòng, không mẫu). */
    private readonly form?: QuoteFormStore,
    /** Tổ chức báo giá (phase 3, mục 16); rỗng thì báo giá tự lấy tổ chức mặc định ở store, không chọn được tổ chức khác. */
    private readonly organizations?: SalesOrganizationReader,
    /** Việc chờ người xem duyệt (plan mục 17.4): bộ lọc "Cần tôi duyệt" và cờ trên màn báo giá. */
    private readonly approvals?: AwaitingApprovalReader,
    private readonly opportunityPlanner?: Pick<OpportunityService, 'planCreation'>,
  ) {}

  private today(): string {
    return vietnamToday(this.now());
  }

  async list(actor: CrmActor, query: QuoteListQuery): Promise<CrmPage<QuoteSummary>> {
    // Màn danh sách báo giá xin thêm báo giá của nhánh (`includeBranch`); ô chọn báo giá để lập hợp đồng thì không.
    const { read: scope } = await this.scopes.listAccess(actor, 'crm.opportunity', query?.tracking ? false : query?.includeBranch);
    // "Cần tôi duyệt" (plan mục 17.4): cùng cách tính với trang Việc cần xử lý.
    const tracking = optionalEnum(query?.tracking, ['open','help','likely','feedback','overdue'] as const, 'theo dõi');
    if (tracking && !canCoach(actor) && !actor.canWriteQuote) throw new CrmForbiddenError('Bạn không có quyền theo dõi báo giá.');
    const awaiting = flagOf(query?.awaitingMyApproval);
    const ids = awaiting ? (this.approvals ? await this.approvals.awaitingQuoteIds(actor) : []) : undefined;
    // Id "Cần tôi duyệt" do máy chủ tính, gồm cả báo giá ngoài phạm vi đang đến lượt người xem: chỉ giới hạn theo id.
    return this.quotes.listQuotes(actor.tenantId, ids && !tracking ? { kind: 'all' } : scope, {
      ...(ids ? { ids } : {}),
      ...(flagOf(query?.contractLinkable) ? { contractLinkable: true } : {}),
      q: normalizeSearch(query.q),
      status: optionalEnum(query.status, QUOTE_STATUSES, 'trạng thái'),
      customerId: optionalId(query.customerId, 'khách hàng') ?? undefined,
      opportunityId: optionalId(query.opportunityId, 'cơ hội') ?? undefined,
      ...(tracking ? { tracking } : {}),
      ownerUserId: tracking && !canCoach(actor) ? actor.userId : optionalId(query.ownerUserId, 'người phụ trách') ?? undefined,
      cursor: decodeCursor(query.cursor),
      page: pageNumber(query.page),
      sort: sortParam(query.sort),
      limit: pageLimit(query.limit),
    });
  }

  /**
   * Chi tiết cho màn xem (`GET quotes/:id`): mở theo phạm vi xem theo nhánh `crm.opportunity`; báo giá chỉ thấy nhờ
   * nhánh gắn `readOnly` (mọi lệnh ghi vẫn theo phạm vi ghi, trả 403). Người đang đến lượt duyệt theo hồ sơ Quy trình
   * mở được đúng báo giá đó dù ngoài phạm vi (`readOnly`, `approverOnly`); hết lượt là 404.
   */
  async view(actor: CrmActor, id: string, versionNo?: unknown): Promise<QuoteDetail> {
    const number = versionNo === undefined || versionNo === '' ? undefined : versionNoOf(versionNo);
    const access = await this.scopes.access(actor, 'crm.opportunity');
    if (!isUuid(id)) throw new CrmNotFoundError(QUOTE_NOT_FOUND);
    const detail = await this.quotes.getQuote(actor.tenantId, access.read, id, number);
    if (!detail) {
      const granted = await this.approverDetail(actor, id, number);
      if (granted) return { ...(await this.present(actor, granted)), readOnly: true, approverOnly: true };
      throw new CrmNotFoundError(number ? 'Không tìm thấy phiên bản báo giá.' : QUOTE_NOT_FOUND);
    }
    // Báo giá của người ngoài phạm vi ghi vẫn ghi được nếu thấy nhờ giai đoạn giao cho mình hay đang theo dõi: kiểm lại.
    const readOnly =
      branchOnlyOwner(access, detail.ownerUserId) && !(await this.quotes.getQuote(actor.tenantId, access.write, id, number));
    const shown = await this.present(actor, detail);
    return readOnly ? { ...shown, readOnly: true } : shown;
  }

  /**
   * Cho các khối đọc cạnh màn chi tiết (đang chờ ai, tiến trình duyệt): như `get`, cộng người đang đến lượt duyệt. Không
   * dùng cho lối ghi.
   */
  async getForReview(actor: CrmActor, id: string, versionNo?: unknown): Promise<QuoteDetail> {
    try {
      return await this.get(actor, id, versionNo);
    } catch (error) {
      const hidden = error instanceof CrmNotFoundError || error instanceof CrmForbiddenError;
      if (!hidden || !(await this.approvals?.isCurrentApprover(actor, id))) throw error;
      return this.view(actor, id, versionNo);
    }
  }

  /** Báo giá đọc ngoài phạm vi vì người xem đang đến lượt duyệt; Quy trình được hỏi lại ở mỗi lần đọc. */
  private async approverDetail(actor: CrmActor, id: string, versionNo?: number): Promise<QuoteDetail | undefined> {
    if (!(await this.approvals?.isCurrentApprover(actor, id))) return undefined;
    return this.quotes.getQuote(actor.tenantId, { kind: 'all' }, id, versionNo);
  }

  /** Chi tiết trong phạm vi ghi (đối tượng liên kết, đọc lại sau khi ghi); không mở theo nhánh. */
  async get(actor: CrmActor, id: string, versionNo?: unknown): Promise<QuoteDetail> {
    return this.present(actor, await this.require(actor, id, versionNo === undefined || versionNo === '' ? undefined : versionNoOf(versionNo)));
  }

  /** Chi tiết kèm tồn khả dụng hiện tại của từng dòng (đọc Kho, lỗi thì để trống) và lý do sẽ cần duyệt. */
  private async present(actor: CrmActor, detail: QuoteDetail): Promise<QuoteDetail> {
    const version = await this.withStock(actor.tenantId, detail.version);
    const costVisible = canViewQuoteCost(actor);
    // Lý do cần duyệt hiện với mọi người lập báo giá; lý do về giá vốn, biên bị che chữ như `hideCost` (số thật không rời server).
    const approvalCheck =
      version.status === 'DRAFT' && version.versionNo === detail.currentVersion && version.lines.length
        ? maskCostReasons((await this.evaluate(actor, detail.id, version, false)).reasons, costVisible)
        : null;
    const businessPlan = this.plans ? await this.plans.detail(actor, detail.id, version) : null;
    // Chỉ là thông tin cho màn xem: không đọc được thì bỏ qua, lệnh gửi duyệt vẫn tự kiểm lại.
    const submittable = version.status === 'DRAFT' && version.versionNo === detail.currentVersion;
    const businessPlanGate = await this.plans?.gate?.(actor.tenantId, detail.id, version, submittable).catch(() => undefined);
    // Chỉ phiên bản hiện tại đang chờ (báo giá Chờ duyệt hoặc PAKD trình riêng đang chờ) mới cần hỏi.
    const pending = version.status === 'PENDING' || businessPlan?.status === 'PENDING';
    const awaitingMyApproval =
      this.approvals && pending && version.versionNo === detail.currentVersion
        ? await this.approvals.awaitingTarget(actor, detail.id)
        : null;
    const flow = (await this.settings.activeFlow?.(actor.tenantId, 'QUOTE')) ?? null;
    return {
      ...detail,
      version: costVisible ? version : hideCost(version),
      approvalCheck,
      approvalFlow: flow ? { id: flow.flowId, name: flow.name, showDiagram: flow.showDiagram } : null,
      businessPlan,
      ...(businessPlanGate ? { businessPlanGate } : {}),
      awaitingMyApproval,
    };
  }

  async create(actor: CrmActor, request: CreateQuoteRequest): Promise<QuoteDetail> {
    requireQuoteWriter(actor);
    const scope = await this.scopes.resolve(actor);
    const opportunityId = optionalId(request?.opportunityId, 'cơ hội');
    let newOpportunityName: string | undefined;
    if (request?.newOpportunityName !== undefined) {
      requireSalesWriter(actor);
      if (opportunityId) {
        throw new CrmValidationError('OPPORTUNITY_CONFLICT', 'Chỉ chọn dự án có sẵn hoặc tạo dự án mới.');
      }
      newOpportunityName = requiredText(request.newOpportunityName, 300, 'tên dự án bán hàng').normalize('NFC').replace(/\s+/gu, ' ');
    }
    let customerId = optionalId(request?.customerId, 'khách hàng');
    let defaultOwner = actor.userId;
    if (opportunityId) {
      const opportunity = await this.opportunities.getOpportunity(actor.tenantId, scope, opportunityId);
      if (!opportunity) {
        await this.scopes.assertNotBranchOnly(actor, 'crm.opportunity', (read) =>
          this.opportunities.getOpportunity(actor.tenantId, read, opportunityId),
        );
        throw new CrmNotFoundError('Không tìm thấy cơ hội.');
      }
      if (opportunity.stageInfo.semantic !== 'OPEN') {
        throw new CrmConflictError('OPPORTUNITY_CLOSED', 'Cơ hội đã đóng (Thắng hoặc Thua), không lập báo giá được.');
      }
      if (customerId && customerId !== opportunity.customerId) {
        throw new CrmValidationError('CUSTOMER_MISMATCH', 'Khách hàng không khớp với cơ hội.');
      }
      customerId = opportunity.customerId;
      defaultOwner = opportunity.ownerUserId;
    } else {
      if (!customerId) throw new CrmValidationError('CUSTOMER_REQUIRED', 'Vui lòng chọn khách hàng hoặc cơ hội.');
      const customer = await this.customers.getCustomer(actor.tenantId, scope, customerId);
      if (!customer) {
        const target = customerId;
        await this.scopes.assertNotBranchOnly(actor, 'crm.customer', (read) => this.customers.getCustomer(actor.tenantId, read, target));
        throw new CrmNotFoundError('Không tìm thấy khách hàng.');
      }
    }
    const ownerUserId = optionalId(request?.ownerUserId, 'người phụ trách') ?? defaultOwner;
    assertOwnerInScope(scope, ownerUserId);
    const validUntil = optionalDate(request?.validUntil, 'hạn hiệu lực') ?? addDays(this.today(), QUOTE_DEFAULT_VALIDITY_DAYS);
    if (validUntil < this.today()) throw new CrmValidationError('INVALID_DATE', 'Hạn hiệu lực không được trước hôm nay.');
    const code = normalizeManualQuoteCode(request?.code);
    if (code && (await this.form?.codeExists(actor.tenantId, code))) throw codeExists();
    // Mẫu và loại bắt buộc: không chọn thì dùng mẫu, loại mặc định; mẫu hoặc loại tắt thì không chọn được.
    const template = await this.pickTemplate(actor.tenantId, request?.templateId);
    const type = await this.pickType(actor.tenantId, request?.quoteTypeId);
    const organization = await this.organizationOnCreate(actor.tenantId, request);
    // Bảng giá chọn lúc lập (không bắt buộc): phải đang bật, còn hiệu lực hôm nay (báo giá mới chưa có ngày tính giá).
    const priceListId =
      request?.priceListId === undefined || request.priceListId === null || request.priceListId === ''
        ? null
        : (await requireSelectablePriceList(this.pricing, actor.tenantId, request.priceListId, this.today())).id;
    const quote: NewQuoteRecord = {
      opportunityId,
      customerId,
      ownerUserId,
      validUntil,
      note: optionalText(request?.note, 4000, 'ghi chú'),
      code,
      quoteName: optionalText(request?.quoteName, 300, 'tên báo giá'),
      quoteDate: optionalDate(request?.quoteDate, 'ngày báo giá'),
      // Trường tuỳ biến: kiểm kiểu và lựa chọn; bắt buộc chỉ ép khi lưu (báo giá mới chưa có dòng hàng).
      customFields: await this.customFields({}, request?.customFields, false, actor.tenantId),
      extraFields: await this.extraFieldsOnCreate(actor, request?.extraFields),
      ...(await this.lineLayoutOnCreate(actor, request?.lineColumns)),
      ...(organization ? { organization } : {}),
      priceListId,
      form: this.form
        ? {
            templateId: template?.id ?? null,
            quoteTypeId: type?.id ?? null,
            discountMode: template?.discountMode ?? 'LINE',
            taxMode: template?.taxMode ?? 'LINE',
          }
        : null,
    };
    if (newOpportunityName) {
      if (!this.opportunityPlanner) throw new CrmConflictError('PIPELINE_NOT_CONFIGURED', 'Chưa cấu hình luồng bán hàng.');
      const { record, placement } = await this.opportunityPlanner.planCreation(actor, scope, {
        name: newOpportunityName,
        customerId,
        ownerUserId,
      });
      const id = await this.opportunities.createOpportunityWithQuote(actor.tenantId, record, placement, quote, actor.userId);
      return this.get(actor, id);
    }
    const id = await this.quotes.createQuote(actor.tenantId, quote, actor.userId);
    return this.get(actor, id);
  }

  /**
   * Tổ chức khi lập (plan mục 16.2): không gửi `organizationId` thì tổ chức mặc định đang bật (nếu có); `null` là không
   * chọn; có id thì phải tồn tại và đang bật. `seller` gửi kèm thì giữ chữ sửa tay; không gửi thì chép từ tổ chức.
   * Không có kho tổ chức: để store chọn tổ chức mặc định như báo giá tự tạo.
   */
  private async organizationOnCreate(tenantId: string, request: CreateQuoteRequest): Promise<QuoteOrganizationInput | undefined> {
    if (!this.organizations) return undefined;
    const requested = request?.organizationId;
    const organization =
      requested === undefined
        ? ((await this.organizations.defaultOrganization(tenantId)) ?? null)
        : requested === null || requested === ''
          ? null
          : await pickSalesOrganization(this.organizations, tenantId, requested);
    const seller =
      request?.seller !== undefined ? quoteSellerOf(request.seller) : organization ? sellerFromOrganization(organization) : null;
    return { organizationId: organization?.id ?? null, seller };
  }

  /**
   * Tổ chức khi sửa: đổi tổ chức mà không gửi `seller` thì chép thông tin tổ chức mới; `null` là bỏ cả tổ chức và
   * thông tin; giữ nguyên id cũ thì không kiểm lại (tổ chức đã tắt vẫn giữ được). `seller` gửi thì lưu (`null` là xoá).
   */
  private async organizationChange(
    tenantId: string,
    current: QuoteOrganizationInput,
    request: UpdateQuoteVersionRequest,
  ): Promise<QuoteOrganizationInput> {
    let { organizationId, seller } = current;
    const requested = request.organizationId;
    if (requested === null || requested === '') {
      organizationId = null;
      seller = null;
    } else if (requested !== undefined && (!isUuid(requested) || requested.toLowerCase() !== current.organizationId)) {
      const organization = await pickSalesOrganization(this.organizations, tenantId, requested);
      organizationId = organization.id;
      seller = sellerFromOrganization(organization);
    }
    if (request.seller !== undefined) seller = quoteSellerOf(request.seller);
    return { organizationId, seller };
  }

  // -------------------------------------------------------------------------
  // Sửa phiên bản
  // -------------------------------------------------------------------------

  async updateVersion(actor: CrmActor, id: string, versionNo: unknown, request: UpdateQuoteVersionRequest): Promise<QuoteDetail> {
    return this.edit(actor, id, versionNo, request?.revision, async (quote, lines) => {
      const version = quote.version;
      if (request.lineSequence !== undefined && version.status !== 'DRAFT') throw quoteNotDraft(version.status);
      const validUntil =
        request.validUntil === undefined ? version.validUntil : optionalDate(request.validUntil, 'hạn hiệu lực');
      if (validUntil && validUntil < this.today()) {
        throw new CrmValidationError('INVALID_DATE', 'Hạn hiệu lực không được trước hôm nay.');
      }
      const priceDate = request.priceDate === undefined ? version.priceDate : optionalDate(request.priceDate, 'ngày tính giá');
      return {
        lines: request.lineSequence === undefined ? lines : reorderLines(lines, request.lineSequence),
        validUntil,
        priceDate,
        priceListId: await this.priceListChange(actor.tenantId, version.priceListId, request.priceListId, priceDate),
        note: request.note === undefined ? version.note : optionalText(request.note, 4000, 'ghi chú'),
        shipping: request.shipping === undefined ? version.shipping : shippingOf(request.shipping),
        ...(await this.formChange(actor, quote, request)),
      };
    });
  }

  /**
   * Bảng giá khi sửa: không gửi là giữ; `null` hoặc rỗng là bỏ chọn (còn dòng thì `price` báo `PRICE_LIST_REQUIRED`);
   * chọn bảng khác thì kiểm đang bật, còn hiệu lực tại ngày tính giá. Đổi bảng hay đổi ngày thì `price` tính lại mọi
   * dòng theo bảng đó, dòng ghi đè giữ ghi đè.
   */
  private async priceListChange(
    tenantId: string,
    current: string | null,
    requested: unknown,
    priceDate: string | null,
  ): Promise<string | null> {
    if (requested === undefined) return current;
    if (requested === null || requested === '') return null;
    if (typeof requested === 'string' && requested.toLowerCase() === current) return current;
    return (await requireSelectablePriceList(this.pricing, tenantId, requested, priceDate ?? this.today())).id;
  }

  /**
   * Trường theo mẫu khi sửa (P2I-04, P2I-05): đổi mã (chỉ khi Nháp, trùng mã 409), tên, ngày, mẫu, loại, chiết khấu
   * và thuế tổng đơn, phí. Báo giá đã có mẫu hoặc loại thì không bỏ trống được; báo giá cũ chưa có thì không bắt
   * buộc. Đổi mẫu thì chế độ theo mẫu mới; chuyển về chế độ theo dòng thì xoá chiết khấu, thuế tổng đơn đã nhập.
   */
  private async formChange(
    actor: CrmActor,
    quote: EditableQuote,
    request: UpdateQuoteVersionRequest,
  ): Promise<{ code?: string | null; form: QuoteFormInput }> {
    const current = quote.version.form;
    let code: string | null = null;
    if (request.code !== undefined) {
      code = normalizeManualQuoteCode(request.code);
      if (!code) throw new CrmValidationError('REQUIRED', 'Vui lòng nhập mã báo giá.');
      if (quote.version.status !== 'DRAFT') {
        throw new CrmConflictError('QUOTE_NOT_DRAFT', 'Chỉ đổi được mã báo giá khi báo giá còn ở trạng thái Nháp.');
      }
      if (code !== quote.head.code && (await this.form?.codeExists(actor.tenantId, code, quote.head.id))) throw codeExists();
    }
    let templateId = current.templateId;
    let discountMode: QuoteAdjustmentMode = current.discountMode;
    let taxMode: QuoteAdjustmentMode = current.taxMode;
    if (request.templateId !== undefined) {
      if (request.templateId === null || request.templateId === '') {
        if (current.templateId) throw new CrmValidationError('TEMPLATE_REQUIRED', 'Vui lòng chọn mẫu báo giá.');
      } else if (!isUuid(request.templateId) || request.templateId.toLowerCase() !== current.templateId) {
        const template = await this.pickTemplate(actor.tenantId, request.templateId);
        templateId = template?.id ?? null;
        discountMode = template?.discountMode ?? 'LINE';
        taxMode = template?.taxMode ?? 'LINE';
      }
    }
    let quoteTypeId = current.quoteTypeId;
    if (request.quoteTypeId !== undefined) {
      if (request.quoteTypeId === null || request.quoteTypeId === '') {
        if (current.quoteTypeId) throw new CrmValidationError('QUOTE_TYPE_REQUIRED', 'Vui lòng chọn loại báo giá.');
      } else if (!isUuid(request.quoteTypeId) || request.quoteTypeId.toLowerCase() !== current.quoteTypeId) {
        quoteTypeId = (await this.pickType(actor.tenantId, request.quoteTypeId))?.id ?? null;
      }
    }
    const keep = (amount: typeof current.orderDiscount): QuoteOrderAmountInput =>
      amount.inputKind === 'PERCENT'
        ? { percent: amount.percent, amount: null }
        : amount.inputKind === 'AMOUNT'
          ? { percent: null, amount: amount.amount }
          : { percent: null, amount: null };
    const modeChanged = discountMode !== current.discountMode || taxMode !== current.taxMode;
    const orderDiscount =
      request.orderDiscount !== undefined
        ? orderAmountOf(request.orderDiscount, 'chiết khấu tổng đơn')
        : modeChanged && discountMode === 'LINE'
          ? EMPTY_ORDER_AMOUNT
          : keep(current.orderDiscount);
    const orderTax =
      request.orderTax !== undefined
        ? orderAmountOf(request.orderTax, 'thuế tổng đơn')
        : modeChanged && taxMode === 'LINE'
          ? EMPTY_ORDER_AMOUNT
          : keep(current.orderTax);
    return {
      ...(code ? { code } : {}),
      form: {
        quoteName: request.quoteName === undefined ? current.quoteName : optionalText(request.quoteName, 300, 'tên báo giá'),
        quoteDate: request.quoteDate === undefined ? current.quoteDate : optionalDate(request.quoteDate, 'ngày báo giá'),
        templateId,
        quoteTypeId,
        discountMode,
        taxMode,
        orderDiscount,
        orderTax,
        fees: request.fees === undefined ? current.fees : feesOf(request.fees),
        // Lưu báo giá thì trường tuỳ biến bắt buộc phải có giá trị (TC-QF-11); xem thì không bị chặn.
        // Trường tuỳ biến cấu hình sẵn không còn hiện trên màn báo giá nên không ép bắt buộc khi lưu.
        customFields: await this.customFields(current.customFields, request.customFields, false, actor.tenantId),
        extraFields: await this.extraFields(current.extraFields, request.extraFields, actor.tenantId),
        ...this.lineExtras(quote, request),
        ...(await this.organizationChange(actor.tenantId, current, request)),
      },
    };
  }

  /** Gộp phần sửa trường tuỳ biến vào giá trị hiện có theo định nghĩa đang bật; không có kho mẫu thì giữ nguyên. */
  private async customFields(
    current: QuoteCustomFields,
    patch: UpdateQuoteVersionRequest['customFields'],
    enforceRequired: boolean,
    tenantId: string,
  ): Promise<QuoteCustomFields> {
    if (!this.form) return current;
    return applyCustomFields(await this.form.listCustomFields(tenantId, 'quote', false), current, patch, enforceRequired);
  }

  /**
   * Trường thêm nhanh của báo giá mới: gửi `extraFields` thì dùng bản gửi; không gửi thì tự thêm các trường người lập đã tick
   * "Lưu dùng lại" (theo đúng thứ tự đã lưu). Đọc danh sách đã lưu lỗi (bảng cài đặt chưa sẵn sàng...) thì bỏ qua, không chặn
   * việc lập báo giá.
   */
  private async extraFieldsOnCreate(actor: CrmActor, requested: unknown): Promise<QuoteExtraField[]> {
    if (requested !== undefined) return this.extraFields([], requested, actor.tenantId);
    if (!this.form) return [];
    try {
      const saved = await this.form.userSavedFields(actor.tenantId, actor.userId);
      if (!saved?.fields.length) return [];
      return savedFieldsToExtras(await this.form.listCustomFields(actor.tenantId, 'quote', false), saved.fields);
    } catch {
      return [];
    }
  }

  /** Trường thêm nhanh sau khi áp phần gửi lên (thay toàn bộ danh sách); không có kho mẫu thì không có định nghĩa để đối chiếu tên. */
  private async extraFields(current: readonly QuoteExtraField[], patch: unknown, tenantId: string): Promise<QuoteExtraField[]> {
    if (patch === undefined) return [...current];
    const definitions = this.form ? await this.form.listCustomFields(tenantId, 'quote', false) : [];
    return applyExtraFields(definitions, current, patch);
  }

  /**
   * Bố cục cột của báo giá mới: gửi `lineColumns` thì dùng bản gửi (thứ tự mặc định, không tắt cột nào); không gửi thì áp bố cục
   * người lập đã lưu (thứ tự, cột chuẩn tắt, cột thêm nhanh đã tick), chưa có thì các cột "Lưu dùng lại" cũ ở cuối bảng. Đọc
   * danh sách đã lưu lỗi thì bỏ qua, không chặn việc lập báo giá.
   */
  private async lineLayoutOnCreate(
    actor: CrmActor,
    requested: unknown,
  ): Promise<{ lineColumns: QuoteLineColumn[]; lineHidden: string[]; lineOrder: string[] }> {
    if (requested !== undefined) return { lineColumns: applyLineColumns([], requested), lineHidden: [], lineOrder: [] };
    if (!this.form) return { lineColumns: [], lineHidden: [], lineOrder: [] };
    try {
      const layout = parseStoredSavedLayout((await this.form.userSettingList(actor.tenantId, quoteSavedLayoutSettingKey(actor.userId)))?.value);
      if (layout.length) {
        const applied = savedLayoutToQuote(layout);
        return { lineColumns: applied.columns, lineHidden: applied.hidden, lineOrder: applied.order };
      }
      const saved = await this.form.userSettingList(actor.tenantId, quoteSavedColumnsSettingKey(actor.userId));
      return { lineColumns: savedColumnsToLineColumns(parseStoredSavedColumns(saved?.value)), lineHidden: [], lineOrder: [] };
    } catch {
      return { lineColumns: [], lineHidden: [], lineOrder: [] };
    }
  }

  /** Cột thêm nhanh và giá trị ô sau khi áp phần gửi lên (`lineColumns`, `lineCells`); không gửi gì thì giữ nguyên. */
  private lineExtras(
    quote: EditableQuote,
    request: UpdateQuoteVersionRequest,
  ): { lineColumns: readonly QuoteLineColumn[]; lineValues: LineCellValues; lineHidden: readonly string[]; lineOrder: readonly string[] } {
    const version = quote.version;
    const lineIds = new Set(version.lines.map((line) => line.id));
    const columns = applyLineColumns(version.form.lineColumns, request.lineColumns);
    const current = cellsOf(version.lines);
    const values = applyLineCells(columns, lineIds, pruneLineCells(columns, lineIds, current), request.lineCells);
    const lineHidden = request.hiddenLineColumns === undefined ? version.form.hiddenLineColumns : normalizeHiddenLineColumns(request.hiddenLineColumns);
    const lineOrder = applyLineColumnOrder(columns, version.form.lineColumnOrder, request.lineColumnOrder);
    return { lineColumns: columns, lineValues: values, lineHidden, lineOrder };
  }

  /** Mẫu chọn lúc lập hoặc đổi: có id thì phải tồn tại và đang bật; không có id thì mẫu mặc định (không có form store: rỗng). */
  private async pickTemplate(tenantId: string, id: unknown): Promise<QuoteTemplate | null> {
    if (id !== undefined && id !== null && id !== '') {
      if (!isUuid(id)) throw new CrmValidationError('INVALID_REFERENCE', 'Mẫu báo giá không hợp lệ.');
      const template = await this.form?.getTemplate(tenantId, id.toLowerCase());
      if (!template) throw new CrmValidationError('TEMPLATE_NOT_FOUND', 'Không tìm thấy mẫu báo giá.');
      if (!template.active) throw new CrmValidationError('TEMPLATE_INACTIVE', 'Mẫu báo giá này đã tắt, vui lòng chọn mẫu khác.');
      return template;
    }
    if (!this.form) return null;
    return (await this.form.listTemplates(tenantId, false)).find((template) => template.isDefault) ?? null;
  }

  private async pickType(tenantId: string, id: unknown): Promise<QuoteType | null> {
    if (id !== undefined && id !== null && id !== '') {
      if (!isUuid(id)) throw new CrmValidationError('INVALID_REFERENCE', 'Loại báo giá không hợp lệ.');
      const type = await this.form?.getType(tenantId, id.toLowerCase());
      if (!type) throw new CrmValidationError('QUOTE_TYPE_NOT_FOUND', 'Không tìm thấy loại báo giá.');
      if (!type.active) throw new CrmValidationError('QUOTE_TYPE_INACTIVE', 'Loại báo giá này đã tắt, vui lòng chọn loại khác.');
      return type;
    }
    if (!this.form) return null;
    return (await this.form.listTypes(tenantId, false)).find((type) => type.isDefault) ?? null;
  }

  async addLine(actor: CrmActor, id: string, versionNo: unknown, request: SaveQuoteLineRequest): Promise<QuoteDetail> {
    return this.edit(actor, id, versionNo, request?.revision, async (quote, lines) => {
      if (!quote.version.priceListId) throw priceListRequired();
      if (lines.length >= QUOTE_LINES_MAX) {
        throw new CrmValidationError('TOO_MANY_LINES', `Mỗi phiên bản báo giá tối đa ${QUOTE_LINES_MAX} dòng.`);
      }
      const line = await this.newLine(actor.tenantId, request, randomUUID());
      return { ...unchanged(quote), lines: [...lines, line] };
    });
  }

  /**
   * Thêm lô dòng vào báo giá Nháp: kiểm từng dòng, có dòng lỗi thì không thêm dòng nào và
   * trả lỗi theo dòng (400 `LINES_INVALID`). Một lần ghi, một lần tính giá. Báo giá không
   * còn Nháp thì 409 (không tạo phiên bản mới như thêm từng dòng).
   *
   * `beforeLineNo` (phase 3, "Chèn"): lô chèn ngay trước dòng có số đó, các dòng sau dời xuống. Mỗi lần lưu, phiên
   * bản ghi lại toàn bộ dòng với số thứ tự liên tục trong cùng transaction (xoá rồi chèn lại), nên không bao giờ có
   * hai dòng cùng `line_no`. Số không có trong phiên bản: 400 `LINE_POSITION_INVALID`.
   */
  async addLines(actor: CrmActor, id: string, versionNo: unknown, request: AddQuoteLinesRequest): Promise<QuoteDetail> {
    const inputs = request?.lines;
    if (!Array.isArray(inputs) || inputs.length === 0) {
      throw new CrmValidationError('LINES_REQUIRED', 'Vui lòng chọn ít nhất một mặt hàng.');
    }
    const beforeLineNo = beforeLineNoOf(request?.beforeLineNo);
    /** Số dòng đứng trước lô mới; lô chiếm vị trí `at + 1` đến `at + inputs.length`. */
    let at = 0;
    try {
      return await this.edit(actor, id, versionNo, request?.revision, async (quote, lines) => {
        if (quote.version.status !== 'DRAFT') throw quoteNotDraft(quote.version.status);
        if (!quote.version.priceListId) throw priceListRequired();
        at = lines.length;
        if (beforeLineNo !== null) {
          at = quote.version.lines.findIndex((line) => line.lineNo === beforeLineNo);
          if (at < 0) throw linePositionInvalid(beforeLineNo);
        }
        if (lines.length + inputs.length > QUOTE_LINES_MAX) {
          throw new CrmValidationError('TOO_MANY_LINES', `Mỗi phiên bản báo giá tối đa ${QUOTE_LINES_MAX} dòng.`);
        }
        const errors: QuoteLineError[] = [];
        const added: LineDraft[] = [];
        for (const [index, input] of inputs.entries()) {
          try {
            added.push(await this.newLine(actor.tenantId, input as SaveQuoteLineRequest, randomUUID()));
          } catch (error) {
            if (!(error instanceof CrmValidationError)) throw error;
            errors.push(lineErrorOf(index + 1, input, error));
          }
        }
        if (errors.length) throw linesInvalid(errors);
        return { ...unchanged(quote), lines: [...lines.slice(0, at), ...added, ...lines.slice(at)] };
      });
    } catch (error) {
      // Lỗi tính giá (chưa có giá bán...) mang số dòng trong toàn báo giá; dòng thuộc lô thì đổi về số dòng của lô.
      const position = error instanceof CrmValidationError ? error.details?.['line'] : undefined;
      if (
        error instanceof CrmValidationError &&
        error.code !== 'LINES_INVALID' &&
        typeof position === 'number' &&
        position > at &&
        position <= at + inputs.length
      ) {
        const index = position - at;
        throw linesInvalid([lineErrorOf(index, inputs[index - 1], error)]);
      }
      throw error;
    }
  }

  async updateLine(
    actor: CrmActor,
    id: string,
    versionNo: unknown,
    lineId: string,
    request: SaveQuoteLineRequest,
  ): Promise<QuoteDetail> {
    return this.edit(actor, id, versionNo, request?.revision, async (quote, lines) => {
      const index = lines.findIndex((line) => line.id === lineId);
      if (index < 0) throw new CrmNotFoundError('Không tìm thấy dòng báo giá.');
      const current = lines[index];
      const materialId = request.materialId === undefined ? current.materialId : request.materialId;
      const next =
        isQuoteFreeMaterialId(current.materialId) && materialId === current.materialId
          ? // Sửa dòng tự do: đổi được tên, đơn vị, số lượng, đơn giá, thuế; không chiết khấu.
            this.freeLine(
              {
                ...request,
                freeName: request.freeName ?? current.materialName,
                unit: request.unit ?? current.unit,
                overrideUnitPrice: request.overrideUnitPrice === undefined ? current.overrideUnitPrice : request.overrideUnitPrice,
                overrideVatRate: request.overrideVatRate === undefined ? current.overrideVatRate : request.overrideVatRate,
                quantity: request.quantity === undefined ? current.quantity : request.quantity,
              },
              current.id,
              current.materialId,
            )
          : typeof materialId === 'string' && materialId.toLowerCase() !== current.materialId
          ? await this.newLine(actor.tenantId, { ...request, materialId }, current.id)
          : {
              ...current,
              quantity: request.quantity === undefined ? current.quantity : quantityOf(request.quantity),
              unit: request.unit === undefined || request.unit === null ? current.unit : requiredText(request.unit, 50, 'đơn vị tính'),
              ...overridesOf(request, current),
            };
      const updated = { ...next, ...devicesOf(request, current) };
      return { ...unchanged(quote), lines: lines.map((line, position) => (position === index ? updated : line)) };
    });
  }

  async removeLine(actor: CrmActor, id: string, versionNo: unknown, lineId: string, revision: unknown): Promise<QuoteDetail> {
    return this.edit(actor, id, versionNo, revision, (quote, lines) => {
      if (!lines.some((line) => line.id === lineId)) throw new CrmNotFoundError('Không tìm thấy dòng báo giá.');
      return { ...unchanged(quote), lines: lines.filter((line) => line.id !== lineId) };
    });
  }

  /** Tính lại theo bảng giá, chính sách và giá vốn hiện tại (không đổi dòng). */
  async recalculate(actor: CrmActor, id: string, versionNo: unknown, request: QuoteRevisionRequest): Promise<QuoteDetail> {
    return this.edit(actor, id, versionNo, request?.revision, (quote, lines) => ({ ...unchanged(quote), lines }));
  }

  /** Sinh phiên bản mới ở Nháp từ phiên bản Đã duyệt, Đã gửi khách, Từ chối duyệt để sửa tiếp. */
  async revise(actor: CrmActor, id: string, versionNo: unknown, request: QuoteRevisionRequest): Promise<QuoteDetail> {
    return this.edit(
      actor,
      id,
      versionNo,
      request?.revision,
      (quote, lines) => ({ ...unchanged(quote), lines }),
      'NEW_VERSION',
    );
  }

  async reviews(actor: CrmActor, id: string) {
    const quote = await this.require(actor, id);
    if (!canCoach(actor) && !(actor.canWriteQuote && actor.userId === quote.ownerUserId)) {
      throw new CrmForbiddenError('Bạn không có quyền xem trao đổi của báo giá này.');
    }
    return this.quotes.reviews(actor.tenantId, id);
  }

  async addReview(actor: CrmActor, id: string, versionNo: unknown, input: QuoteNoteRequest) {
    const quote = await this.requireEditable(actor, id, versionNoOf(versionNo));
    assertNotFromTestinghub(quote.head.externalOrigin);
    if (!isOpenQuoteStatus(quote.version.status)) throw new CrmConflictError('QUOTE_CLOSED', 'Báo giá đã đóng.');
    const base = this.ref(quote, input?.revision);
    const entry = reviewNote(
      input,
      actor.displayName,
      actor.canWriteQuote && actor.userId === quote.head.ownerUserId,
      canCoach(actor),
    );
    await this.quotes.addReview(actor.tenantId, id, base, entry, actor.userId);
    return this.quotes.reviews(actor.tenantId, id);
  }

  async changes(actor: CrmActor, id: string, versionNo: unknown, input: QuoteChangesRequest): Promise<QuoteDetail> {
    return this.edit(actor, id, versionNo, input?.revision, async (quote, lines) => {
      if (quote.head.ownerUserId !== actor.userId && !actor.isTenantAdmin && !actor.canManage) {
        throw new CrmForbiddenError('Chỉ Sales phụ trách được cập nhật dòng báo giá.');
      }
      const version = quote.version;
      const rows = reviewRows(input, version);
      const parts: Record<string, QuotePriceParts> = { ...version.priceParts };
      const updates = new Map(rows.map((row) => [row.lineId, row]));
      const next: LineDraft[] = [];
      function remember(lineId: string, value: QuotePriceParts) {
        parts[lineId] = { material: value.material, labor: value.labor, origin: value.origin, code: value.code };
      }
      for (const line of lines) {
        const row = updates.get(line.id);
        if (row?.remove) continue;
        const incoming = row?.incoming;
        if ((row?.price || row?.acceptCode) && incoming && row.original)
          remember(line.id, {
            ...(row.price ? incoming : row.original),
            code: row.acceptCode ? incoming.code : parts[line.id]?.code,
            origin: input.source === 'FEEDBACK' ? row.original.origin : incoming.origin,
          });
        next.push({
          ...line,
          quantity: row?.quantity && incoming ? quantityOf(incoming.quantity) : line.quantity,
          ...(row?.price && incoming ? { overrideUnitPrice: partsTotal(incoming), overrideDiscountPercent: null } : {}),
        });
      }
      for (const row of rows) {
        if (row.add && row.incoming) {
          const item = row.incoming;
          const added = await this.newLine(
            actor.tenantId,
            {
              revision: input.revision,
              freeName: item.name,
              unit: item.unit,
              quantity: item.quantity,
              overrideUnitPrice: partsTotal(item),
              overrideVatRate: input.vat,
            },
            randomUUID(),
          );
          remember(added.id, item);
          next.push(added);
        }
      }
      const applied = rows.filter((r) => r.add || r.remove || r.price || r.quantity || r.acceptCode).length;
      const pending = rows.filter(({ original, incoming, price, quantity, add, remove, acceptCode, keyChanged }) => {
        if (!original) return !add;
        if (!incoming) return !remove;
        return (
          (!price && (original.material !== incoming.material || original.labor !== incoming.labor)) ||
          (!quantity && original.quantity !== incoming.quantity) ||
          (!acceptCode && incoming.code !== undefined && original.code !== incoming.code) ||
          keyChanged || original.name !== incoming.name || original.origin !== incoming.origin ||
          (incoming.amount != null && !price && !quantity && Math.round(incoming.amount) !== original.amount)
        );
      }).length;
      const review: NewQuoteReview | undefined =
        input.source === 'FEEDBACK'
          ? {
              author: actor.displayName,
              signal: pending ? 'HELP' : 'ACTIVE',
              nextAt: null,
              text: `Excel có ${rows.length} dòng khác biệt. Sales cập nhật ${applied} dòng. Còn ${pending} dòng cần xem xét.`,
              feedback: {
                file: requiredText(input.file, 255, 'tên tệp'),
                sheet: requiredText(input.sheet, 80, 'tên trang tính'),
                ...(input.templateName ? { templateName: requiredText(input.templateName, 100, 'tên mẫu Excel') } : {}),
                ...(input.confirmAmounts === true ? { confirmedAmounts: true } : {}),
                base: version.versionNo,
                previousTotal: version.totals.totalAmount,
                draftTotal: 0,
                rows,
              },
            }
          : undefined;
      return { ...unchanged(quote), lines: next, priceParts: parts, review };
    });
  }

  async compare(actor: CrmActor, id: string, from: unknown, to: unknown): Promise<QuoteComparison> {
    // So sánh phiên bản là đọc: mở theo phạm vi xem theo nhánh như màn chi tiết.
    const left = await this.require(actor, id, versionNoOf(from), 'read');
    const right = await this.require(actor, id, versionNoOf(to), 'read');
    const comparison = compareQuoteVersions(left.id, left.version, right.version);
    if (canViewQuoteCost(actor)) return comparison;
    return {
      ...comparison,
      from: hideCost(comparison.from),
      to: hideCost(comparison.to),
      totalsDelta: { ...comparison.totalsDelta, profit: 0 },
    };
  }

  /**
   * Tìm mặt hàng để thêm dòng, theo trang (xếp theo mã; `cursor` là mã cuối của trang trước). `kind`: lọc nhóm
   * (STOCK, SERVICE). Có `quoteId`: chỉ mặt hàng có dòng trong bảng giá đã chọn của phiên bản tại ngày tính giá, cộng
   * hợp đồng khung của khách (đúng ĐVT); phiên bản chưa chọn bảng giá thì danh sách rỗng.
   */
  async catalogMaterials(
    actor: CrmActor,
    query: {
      search?: unknown;
      limit?: unknown;
      cursor?: unknown;
      kind?: unknown;
      tradeCategory?: unknown;
      quoteId?: unknown;
      versionNo?: unknown;
    },
  ): Promise<CrmCatalogPage> {
    const search = normalizeSearch(query.search) ?? '';
    const limit = Math.min(pageLimit(query.limit ?? CATALOG_SEARCH_LIMIT), 100);
    const cursor = typeof query.cursor === 'string' && query.cursor.trim() ? query.cursor.trim().slice(0, 100) : undefined;
    const kinds = catalogKindsOf(query.kind);
    const tradeCategory = typeof query.tradeCategory === 'string' && query.tradeCategory.trim() ? query.tradeCategory.trim().slice(0, 100) : undefined;
    const page =
      query.quoteId === undefined || query.quoteId === ''
        ? await this.catalogPage(actor.tenantId, search, limit, cursor, kinds, tradeCategory)
        : await this.pricedCatalogPage(actor, String(query.quoteId), query.versionNo, { search, limit, cursor, kinds, tradeCategory });
    return {
      nextCursor: page.nextCursor,
      items: page.materials.map((material) => ({
        id: material.id,
        code: material.code,
        name: material.name,
        unit: material.unit,
        kind: material.kind ?? null,
        category: material.category,
        tradeCategory: material.tradeCategory ?? null,
        salePrice: material.salePrice ?? null,
        vatRate: material.vatRate ?? null,
        // Giá vốn bình quân chỉ cho người xem được giá vốn báo giá (`crm.quote.cost.read`).
        avgCost: canViewQuoteCost(actor) ? (material.avgCost ?? null) : null,
        totalAvailable: material.totalAvailable ?? null,
        availableByWarehouse: material.availableByWarehouse ?? null,
      })),
    };
  }

  /** Phân loại đang dùng trên mặt hàng ở Kho, cho ô lọc Phân loại; `kind` thu hẹp theo nhóm. */
  /** Gợi ý tên trường thêm nhanh: tên đã dùng ở các báo giá của công ty, dùng nhiều trước (tối đa 200). */
  /** Phiếu lập bên Testinghub chưa thành báo giá (chờ hoặc lỗi): người lập báo giá xem để xử lý (thêm mã ở Kho...). */
  async testinghubInbound(actor: CrmActor): Promise<QuoteExternalInboundItem[]> {
    requireQuoteWriter(actor);
    return (await this.quotes.externalInbound?.(actor.tenantId)) ?? [];
  }

  /**
   * Giá gần đây của một mặt hàng khi lập báo giá: nhóm khách của báo giá này và nhóm hệ thống. Cố ý vượt phạm vi dữ liệu
   * (thấy giá của người phụ trách khác) nên chỉ mở cho người sửa được chính báo giá Nháp đang lập; khách lấy từ báo giá,
   * không nhận từ trình duyệt. Mức Ẩn danh thì bỏ hẳn mã, khách, người phụ trách ở nhóm hệ thống; mức Tắt thì không tra.
   */
  async priceHistory(actor: CrmActor, id: string, versionNo: unknown, materialId: unknown): Promise<QuotePriceHistory> {
    requireQuoteWriter(actor);
    // Dòng tự do dùng chung một mã giả, không phải mặt hàng.
    if (!isUuid(materialId) || isQuoteFreeMaterialId(materialId.toLowerCase())) {
      throw new CrmValidationError('INVALID_REFERENCE', 'Mặt hàng không hợp lệ.');
    }
    const { head, version } = await this.requireEditable(actor, id, versionNoOf(versionNo));
    assertNotFromTestinghub(head.externalOrigin);
    if (version.versionNo !== head.currentVersion || version.status !== 'DRAFT') throw quoteNotDraft(version.status);
    const systemVisibility = (await this.form?.priceHistoryVisibility(actor.tenantId)) ?? DEFAULT_QUOTE_PRICE_HISTORY_VISIBILITY;
    const found = await this.quotes.priceHistory(actor.tenantId, {
      quoteId: head.id,
      customerId: head.customerId,
      materialId: materialId.toLowerCase(),
      system: systemVisibility !== 'OFF',
    });
    return {
      systemVisibility,
      customer: found.customer,
      system: systemVisibility === 'FULL' ? found.system : systemVisibility === 'ANONYMOUS' ? found.system.map(anonymousPrice) : [],
    };
  }

  async extraFieldLabels(actor: CrmActor): Promise<string[]> {
    const labels = await this.quotes.extraFieldLabels(actor.tenantId);
    return labels.slice(0, 200).map((entry) => entry.label);
  }

  async catalogTradeCategories(actor: CrmActor, kind: unknown): Promise<string[]> {
    if (!this.catalog.tradeCategories) return [];
    return this.catalog.tradeCategories(actor.tenantId, catalogKindsOf(kind) ?? [...CATALOG_MATERIAL_KINDS]);
  }

  /** Lấy dư một dòng để biết còn trang sau. */
  private async catalogPage(
    tenantId: string,
    search: string,
    limit: number,
    cursor: string | undefined,
    kinds: readonly CatalogMaterialKind[] | undefined,
    tradeCategory: string | undefined,
  ): Promise<{ materials: CatalogMaterial[]; nextCursor: string | null }> {
    const rows = await this.catalog.search(tenantId, search, limit + 1, { cursor, kinds, tradeCategory });
    const materials = rows.slice(0, limit);
    return { materials, nextCursor: rows.length > limit ? materials[materials.length - 1].code : null };
  }

  private async pricedCatalogPage(
    actor: CrmActor,
    quoteId: string,
    versionNo: unknown,
    query: {
      search: string;
      limit: number;
      cursor: string | undefined;
      kinds: readonly CatalogMaterialKind[] | undefined;
      tradeCategory: string | undefined;
    },
  ): Promise<{ materials: CatalogMaterial[]; nextCursor: string | null }> {
    const quote = await this.requireEditable(actor, quoteId, versionNoOf(versionNo));
    // Chưa chọn bảng giá thì chưa thêm được dòng: không liệt kê mặt hàng nào.
    if (!quote.version.priceListId) return { materials: [], nextCursor: null };
    const rows = await this.pricing.pricedMaterials(actor.tenantId, {
      date: quote.version.priceDate ?? this.today(),
      priceListId: quote.version.priceListId,
      customerId: quote.head.customerId,
      search: query.search,
      limit: query.limit + 1,
      cursor: query.cursor,
    });
    const priced = rows.slice(0, query.limit);
    const nextCursor = rows.length > query.limit ? priced[priced.length - 1].code : null;
    if (!priced.length) return { materials: [], nextCursor };
    const known = await this.catalog.materials(
      actor.tenantId,
      priced.map((entry) => entry.materialId),
    );
    // Dòng mới lấy ĐVT của danh mục Kho; giá phải đúng ĐVT đó thì mới tính được (Kho không có ĐVT thì không thêm được).
    const materials = priced.flatMap((entry) => {
      const material = known.get(entry.materialId);
      const priceable = material?.unit && entry.units.includes(material.unit.trim().toLowerCase());
      const inKind = !query.kinds || query.kinds.includes((material?.kind ?? 'STOCK') as CatalogMaterialKind);
      const inCategory = !query.tradeCategory || material?.tradeCategory?.trim().toLowerCase() === query.tradeCategory.toLowerCase();
      return material && priceable && inKind && inCategory ? [material] : [];
    });
    return { materials, nextCursor };
  }

  // -------------------------------------------------------------------------
  // Duyệt và trạng thái
  // -------------------------------------------------------------------------

  async submit(actor: CrmActor, id: string, versionNo: unknown, request: QuoteRevisionRequest): Promise<QuoteDetail> {
    requireQuoteWriter(actor);
    const quote = await this.requireEditable(actor, id, versionNoOf(versionNo));
    assertNotFromTestinghub(quote.head.externalOrigin);
    const base = this.ref(quote, request?.revision);
    if (quote.version.status !== 'DRAFT') {
      throw new CrmConflictError('QUOTE_ALREADY_SUBMITTED', 'Phiên bản này đã được gửi duyệt.');
    }
    if (quote.version.versionNo !== quote.head.currentVersion) {
      throw new CrmConflictError('QUOTE_VERSION_READ_ONLY', 'Phiên bản cũ chỉ đọc.');
    }
    if (!quote.version.lines.length) {
      throw new CrmValidationError('QUOTE_EMPTY', 'Báo giá chưa có dòng hàng nào.');
    }
    if (quote.version.validUntil && quote.version.validUntil < this.today()) {
      throw new CrmConflictError('QUOTE_EXPIRED', 'Báo giá đã quá hạn hiệu lực; vui lòng đổi hạn trước khi gửi duyệt.');
    }
    const { reasons, attachment, approvedPlan } = await this.evaluate(actor, id, quote.version, true);
    // Có luồng duyệt Hoạt động (Quy trình duyệt trong Kinh doanh): luồng quyết định, kể cả khi không vượt ngưỡng (nhánh
    // không có bước duyệt nào là duyệt thẳng). Chưa có luồng thì giữ cách cũ theo ngưỡng.
    const flow = (await this.settings.activeFlow?.(actor.tenantId, 'QUOTE')) ?? null;
    // Không vượt ngưỡng, hoặc quản trị viên tenant gửi duyệt: duyệt thẳng, vẫn lưu lý do cần duyệt để đối chiếu.
    if (!flow && (!reasons.length || actor.isTenantAdmin)) {
      await this.quotes.submit(
        actor.tenantId,
        id,
        base,
        {
          outcome: 'APPROVED',
          reasons,
          procedure: null,
          approvalRequested: null,
          approvedNote: reasons.length ? 'Quản trị viên gửi duyệt, duyệt thẳng' : null,
          ...(approvedPlan ? { requiredPlan: approvedPlan } : {}),
        },
        actor.userId,
      );
      return this.get(actor, id);
    }

    const binding = flow
      ? { mode: 'PROCEDURE' as const, procedureDefinitionId: flow.definitionId }
      : await this.settings.binding(actor.tenantId, 'QUOTE');
    const viaProcedure = binding.mode === 'PROCEDURE' && !!binding.procedureDefinitionId;
    const recipients = viaProcedure ? [] : await this.superiors(actor.tenantId, actor.userId);
    const totals = quote.version.totals;
    const linkId = await this.quotes.submit(
      actor.tenantId,
      id,
      base,
      {
        outcome: 'PENDING',
        reasons,
        procedure: viaProcedure
          ? {
              definitionId: binding.procedureDefinitionId as string,
              title: `Duyệt báo giá ${quote.head.code} v${quote.version.versionNo} - ${quote.head.customerName}`.slice(0, 255),
            }
          : null,
        approvalRequested: {
          quoteId: id,
          quoteCode: quote.head.code,
          versionNo: quote.version.versionNo,
          customerName: quote.head.customerName,
          totalAmount: totals.totalAmount,
          reasons: reasons.map(noticeReasonText),
          requesterUserId: actor.userId,
          actorUserId: actor.userId,
          recipientUserIds: recipients,
          summary: `Báo giá ${quote.head.code} (${quote.head.customerName}) cần duyệt: ${reasons[0] ? noticeReasonText(reasons[0]) : `theo ${flow ? `luồng “${flow.name}”` : 'cấu hình duyệt'}`}`.slice(0, 500),
          deepLink: quoteDeepLink(id),
        },
        businessPlan: attachment,
        ...(approvedPlan ? { requiredPlan: approvedPlan } : {}),
      },
      actor.userId,
    );
    // Tạo phiên Quy trình ngay sau khi commit; lỗi đã ghi vào liên kết và worker thử lại.
    if (linkId) await this.links.start(actor.tenantId, linkId).catch(() => undefined);
    return this.get(actor, id);
  }

  /**
   * Xoá hẳn báo giá còn Nháp hoặc Chờ duyệt, chỉ có một phiên bản. Người phụ trách báo giá (có quyền lập báo giá) hoặc
   * quản trị bán hàng (`crm.manage`, không cần quyền lập báo giá). Đang duyệt qua Quy trình thì huỷ hồ sơ bên Quy trình trước (liên kết tạm đóng để kết quả đến
   * giữa chừng không áp vào); không huỷ được hoặc xoá lỗi thì mở lại liên kết, báo giá giữ nguyên.
   */
  async remove(actor: CrmActor, id: string): Promise<void> {
    if (!actor.isTenantAdmin && actor.canDeleteQuote !== true) throw new CrmForbiddenError('Bạn không có quyền xoá báo giá.');
    const manager = actor.isTenantAdmin || actor.canManage;
    if (!manager) requireQuoteWriter(actor);
    const detail = await this.require(actor, id);
    assertNotFromTestinghub(detail.external?.origin);
    if (!manager && detail.ownerUserId !== actor.userId) {
      throw new CrmForbiddenError('Chỉ người phụ trách báo giá hoặc quản trị bán hàng được xoá báo giá.');
    }
    const reason = `Báo giá ${detail.code} đã bị xoá bên Bán hàng.`;
    const plan = await this.quotes.prepareDelete(actor.tenantId, id);
    try {
      for (const link of plan.links) {
        if (!link.instanceId) continue;
        const result = this.links.cancel
          ? await this.links.cancel(actor.tenantId, link.instanceId, { reason, actorUserId: actor.userId, actorName: actor.displayName })
          : 'unsupported';
        if (result === 'finished') {
          throw new CrmConflictError('QUOTE_PROCEDURE_FINISHED', 'Hồ sơ duyệt bên Quy trình vừa kết thúc nên không xoá được; tải lại báo giá để xem kết quả.');
        }
        if (result === 'unsupported') {
          throw new CrmConflictError('QUOTE_PROCEDURE_CANCEL_UNAVAILABLE', 'Chưa huỷ được hồ sơ duyệt bên Quy trình; vui lòng thử lại sau.');
        }
      }
      await this.quotes.deleteQuote(actor.tenantId, id, actor.userId, reason);
    } catch (cause) {
      await this.quotes.reopenDeletionLinks(actor.tenantId, plan.links).catch(() => undefined);
      throw cause;
    }
  }

  async approve(actor: CrmActor, id: string, versionNo: unknown, request: QuoteDecisionRequest): Promise<QuoteDetail> {
    return this.decide(actor, id, versionNo, request, 'APPROVED');
  }

  async reject(actor: CrmActor, id: string, versionNo: unknown, request: QuoteDecisionRequest): Promise<QuoteDetail> {
    return this.decide(actor, id, versionNo, request, 'REJECTED');
  }

  async send(actor: CrmActor, id: string, versionNo: unknown, request: QuoteDecisionRequest): Promise<QuoteDetail> {
    return this.customerStep(actor, id, versionNo, request, 'SENT', 'send');
  }

  async accept(actor: CrmActor, id: string, versionNo: unknown, request: QuoteDecisionRequest): Promise<QuoteDetail> {
    return this.customerStep(actor, id, versionNo, request, 'ACCEPTED', 'accept');
  }

  async decline(actor: CrmActor, id: string, versionNo: unknown, request: QuoteDecisionRequest): Promise<QuoteDetail> {
    return this.customerStep(actor, id, versionNo, request, 'DECLINED', 'decline');
  }

  /** Hoàn tác "Khách chấp nhận" hoặc "Khách từ chối" bấm nhầm; bắt buộc lý do. Điều kiện kiểm khi đã khoá báo giá. */
  async reopen(actor: CrmActor, id: string, versionNo: unknown, request: QuoteDecisionRequest): Promise<QuoteDetail> {
    requireQuoteWriter(actor);
    const detail = await this.require(actor, id, versionNoOf(versionNo));
    assertNotFromTestinghub(detail.external?.origin);
    const version = detail.version;
    if (version.versionNo !== detail.currentVersion) {
      throw new CrmConflictError('QUOTE_VERSION_READ_ONLY', 'Phiên bản cũ chỉ đọc.');
    }
    const reason = optionalReason(request?.reason, 'lý do');
    if (!reason) throw new CrmValidationError('REASON_REQUIRED', 'Phải ghi lý do hoàn tác.');
    await this.quotes.reopen(
      actor.tenantId,
      id,
      { versionId: version.id, versionNo: version.versionNo, status: version.status, revision: revisionOf(request?.revision) },
      reason,
      actor.userId,
    );
    return this.get(actor, id);
  }

  /** Lý do cần duyệt nếu `actor` gửi phiên bản này (theo vai trò của chính actor). */
  private async evaluate(
    actor: CrmActor,
    quoteId: string,
    version: QuoteVersion,
    forSubmit: boolean,
  ): Promise<{ reasons: QuoteApprovalReason[]; attachment: PlanAttachment | null; approvedPlan?: PlanSubmissionCheck['approvedPlan'] }> {
    const settings = await this.settings.approvalSettings(actor.tenantId);
    const reasons = evaluateQuoteApproval({
      settings,
      tier: quoteRoleTier(actor),
      lines: version.lines,
      totalDiscountPercent: version.totals.discountPercent,
      marginPercent: version.totals.marginPercent,
    });
    // PAKD (P2D-04, P2D-05): PAKD đang soạn cần duyệt cùng báo giá; lệch PAKD đã duyệt gần nhất thì buộc trình lại.
    const plan = this.plans ? await this.plans.check(actor.tenantId, quoteId, version, forSubmit) : null;
    return { reasons: [...reasons, ...(plan?.reasons ?? [])], attachment: plan?.attachment ?? null, approvedPlan: plan?.approvedPlan };
  }

  private async decide(
    actor: CrmActor,
    id: string,
    versionNo: unknown,
    request: QuoteDecisionRequest,
    to: 'APPROVED' | 'REJECTED',
  ): Promise<QuoteDetail> {
    requireQuoteApprover(actor);
    const detail = await this.require(actor, id, versionNoOf(versionNo));
    assertNotFromTestinghub(detail.external?.origin);
    const version = detail.version;
    assertQuoteTransition(version.status, to);
    if (version.submittedBy === actor.userId) {
      throw new CrmForbiddenError('Không được tự duyệt báo giá do mình gửi.');
    }
    // Đang duyệt qua Quy trình: kết quả đến từ Quy trình. Chỉ duyệt tay khi Quy trình không tạo được phiên.
    const link = detail.procedure;
    if (link && !(link.status === 'FAILED' && !link.instanceId) && link.status !== 'CLOSED') {
      throw new CrmConflictError(
        'QUOTE_IN_PROCEDURE',
        'Báo giá đang được duyệt qua Quy trình; vui lòng thao tác trên hồ sơ Quy trình.',
      );
    }
    const reason = optionalReason(request?.reason, 'lý do');
    if (to === 'REJECTED' && !reason) throw new CrmValidationError('REASON_REQUIRED', 'Phải ghi lý do từ chối.');
    await this.quotes.transition(
      actor.tenantId,
      id,
      { versionId: version.id, versionNo: version.versionNo, status: version.status, revision: revisionOf(request?.revision) },
      { from: version.status, to, action: to === 'APPROVED' ? 'approve' : 'reject', reason },
      actor.userId,
    );
    return this.get(actor, id);
  }

  private async customerStep(
    actor: CrmActor,
    id: string,
    versionNo: unknown,
    request: QuoteDecisionRequest,
    to: 'SENT' | 'ACCEPTED' | 'DECLINED',
    action: string,
  ): Promise<QuoteDetail> {
    requireQuoteWriter(actor);
    const detail = await this.require(actor, id, versionNoOf(versionNo));
    assertNotFromTestinghub(detail.external?.origin);
    const version = detail.version;
    if (version.versionNo !== detail.currentVersion) {
      throw new CrmConflictError('QUOTE_VERSION_READ_ONLY', 'Phiên bản cũ chỉ đọc.');
    }
    assertCustomerTransition(version.status, to, version.validUntil, this.today());
    const reason = optionalReason(request?.reason, 'lý do');
    if (to === 'DECLINED' && !reason) throw new CrmValidationError('REASON_REQUIRED', 'Phải ghi lý do khách từ chối.');
    await this.quotes.transition(
      actor.tenantId,
      id,
      { versionId: version.id, versionNo: version.versionNo, status: version.status, revision: revisionOf(request?.revision) },
      { from: version.status, to, action, reason },
      actor.userId,
    );
    return this.get(actor, id);
  }

  // -------------------------------------------------------------------------
  // Tính giá
  // -------------------------------------------------------------------------

  private async edit(
    actor: CrmActor,
    id: string,
    versionNo: unknown,
    revision: unknown,
    change: (quote: EditableQuote, lines: LineDraft[]) => QuoteChange | Promise<QuoteChange>,
    forcePlan?: QuoteEditPlan,
  ): Promise<QuoteDetail> {
    requireQuoteWriter(actor);
    const quote = await this.requireEditable(actor, id, versionNoOf(versionNo));
    assertNotFromTestinghub(quote.head.externalOrigin);
    const base = this.ref(quote, revision);
    const plan = planQuoteEdit({
      currentVersion: quote.head.currentVersion,
      versionNo: quote.version.versionNo,
      status: quote.version.status,
    });
    if (forcePlan && plan !== forcePlan) {
      throw new CrmConflictError('QUOTE_IS_DRAFT', 'Phiên bản đang ở Nháp, sửa trực tiếp không cần tạo phiên bản mới.');
    }
    const drafts = quote.version.lines.map(
      (line): LineDraft => ({
        id: line.id,
        materialId: line.materialId,
        materialCode: line.materialCode,
        materialName: line.materialName,
        unit: line.unit,
        materialKind: line.materialKind,
        category: line.category,
        quantity: line.quantity,
        overrideUnitPrice: line.overrideUnitPrice,
        overrideDiscountPercent: line.overrideDiscountPercent,
        overrideVatRate: line.overrideVatRate,
        previousUnitCost: line.estUnitCost,
        plantName: line.plantName ?? null,
        voltageKv: line.voltageKv ?? null,
        deviceName: line.deviceName ?? null,
      }),
    );
    const next = await change(quote, drafts);
    // Phiên bản mới dùng id dòng mới (dòng của bản cũ giữ nguyên, chỉ đọc).
    const lines = plan === 'NEW_VERSION' ? next.lines.map((line) => ({ ...line, id: randomUUID() })) : next.lines;
    // Giá trị ô của cột thêm nhanh theo id dòng: phiên bản mới đổi id dòng nên đổi theo; dòng đã xoá, cột đã bỏ thì gỡ ô.
    const lineValues = pruneLineCells(
      next.form.lineColumns,
      new Set(lines.map((line) => line.id)),
      plan === 'NEW_VERSION'
        ? remapLineCells(next.form.lineValues, new Map(next.lines.map((line, index) => [line.id, lines[index].id])))
        : next.form.lineValues,
    );
    const write = await this.price(actor.tenantId, quote, { ...next, lines, form: { ...next.form, lineValues } });
    // Khi nhận phản hồi, không để chính sách giá thay đổi âm thầm những dòng Sales đã giữ.
    if (next.review?.feedback) {
      const previous = new Map(quote.version.lines.map(line => [line.id, line]));
      const accepted = new Set(next.review.feedback.rows.filter(row => row.price).map(row => row.lineId));
      const drift = write.lines.some((line, index) => {
        const old = previous.get(next.lines[index].id);
        return old && !accepted.has(old.id) && old.unitPrice !== line.unitPrice;
      });
      if (drift) {
        throw new CrmConflictError('QUOTE_PRICE_CHANGED',
          'Giá theo bảng giá hoặc chính sách đã thay đổi. Kiểm tra lại đơn giá trước khi tạo phiên bản mới.');
      }
    }
    const split = next.priceParts ?? quote.version.priceParts;
    const priceParts: Record<string, QuotePriceParts> = {};
    if (split) {
      const originalMaterials = new Map(quote.version.lines.map((line) => [line.id, line.materialId]));
      for (const [index, line] of write.lines.entries()) {
        const sourceId = next.lines[index].id;
        if (originalMaterials.has(sourceId) && originalMaterials.get(sourceId) !== line.materialId) continue;
        const parts = split[sourceId];
        if (parts && partsTotal(parts) === line.unitPrice) priceParts[line.id] = parts;
        else if (parts?.code) priceParts[line.id] = { ...parts, material: line.unitPrice, labor: null };
      }
    }
    if (next.review?.feedback) next.review.feedback.draftTotal = write.totals.totalAmount;
    await this.quotes.saveVersion(
      actor.tenantId,
      id,
      base,
      plan,
      {
        ...write,
        ...(split ? { priceParts } : {}),
        ...(next.review ? { review: next.review } : {}),
      },
      actor.userId,
    );
    return this.get(actor, id);
  }

  private async price(
    tenantId: string,
    quote: EditableQuote,
    next: QuoteChange,
  ): Promise<QuoteVersionWrite> {
    const date = next.priceDate ?? this.today();
    // Có dòng thì phải có bảng giá, và bảng đó phải còn bật, còn hiệu lực tại ngày tính giá (bảng bị tắt hoặc đổi ngày
    // tính giá ra ngoài hiệu lực: `PRICE_LIST_NOT_EFFECTIVE`). Phiên bản chưa có dòng thì không cần.
    if (next.lines.length) {
      if (!next.priceListId) throw priceListRequired();
      await requireSelectablePriceList(this.pricing, tenantId, next.priceListId, date);
    }
    // Dòng tự do không có ở Kho, bảng giá hay hợp đồng: không tra các nơi đó.
    const materialIds = [...new Set(next.lines.filter((line) => !isQuoteFreeMaterialId(line.materialId)).map((line) => line.materialId))];
    const [priceLists, policies, cap, known, contractPrices] = await Promise.all([
      materialIds.length && next.priceListId
        ? this.pricing.priceListsForPricing(tenantId, date, next.priceListId, materialIds)
        : Promise.resolve([]),
      this.pricing.policiesForPricing(tenantId, date),
      this.pricing.discountCapPercent(tenantId),
      materialIds.length ? this.catalog.materials(tenantId, materialIds) : Promise.resolve(new Map<string, CatalogMaterial>()),
      // Giá khung hợp đồng khung, nguyên tắc đang hiệu lực của khách đứng trước bảng giá (T4-02).
      this.pricing.contractPricesForPricing(tenantId, date, quote.head.customerId, materialIds),
    ]);
    // Danh mục còn mặt hàng thì làm mới bản chụp mã, tên, loại; không thì giữ bản chụp cũ.
    const lines = next.lines.map((line) => {
      const material = known.get(line.materialId);
      return material
        ? {
            ...line,
            materialCode: material.code,
            materialName: material.name,
            materialKind: material.kind ?? line.materialKind,
            category: material.category ?? line.category,
          }
        : line;
    });
    const inputs: PricingLineInput[] = lines.map((line) => ({
      materialId: line.materialId,
      materialCode: line.materialCode,
      materialName: line.materialName,
      category: line.category,
      quantity: line.quantity,
      unit: line.unit,
      override: {
        unitPrice: line.overrideUnitPrice,
        discountPercent: line.overrideDiscountPercent,
        vatRate: line.overrideVatRate,
      },
    }));
    const shipping = next.shipping;
    const priced = priceQuote({
      date,
      customerId: quote.head.customerId,
      customerGroupId: quote.head.customerGroupId,
      priceListId: next.priceListId,
      lines: inputs,
      priceLists,
      policies,
      contractPrices,
      discountCapPercent: cap,
      shipping: shipping.amount > 0 ? { amount: shipping.amount, vatRate: shipping.vatRate } : null,
      // Mẫu báo giá quyết định chiết khấu, VAT theo dòng hay theo tổng đơn (P2I-03); mẫu theo dòng giữ đúng phase 1.
      discountMode: next.form.discountMode,
      taxMode: next.form.taxMode,
    });
    const adjusted = applyQuoteAdjustments({
      discountMode: next.form.discountMode,
      taxMode: next.form.taxMode,
      pricing: priced.totals,
      shippingVatAmount: priced.shipping?.vatAmount ?? 0,
      orderDiscount: next.form.orderDiscount,
      orderTax: next.form.orderTax,
      fees: next.form.fees,
    });
    const records: QuoteLineRecord[] = priced.lines.map((pricedLine, index) => {
      const line = lines[index];
      const material = known.get(line.materialId);
      const catalogCost = material?.avgCost ?? null;
      // Kho trả giá bình quân 0 cho hàng chưa từng nhập kho: với hàng hoá đó là "chưa có giá vốn", không phải giá vốn 0.
      const unitCost =
        line.materialKind === 'SERVICE'
          ? catalogCost
          : material
            ? catalogCost !== null && catalogCost > 0
              ? catalogCost
              : null
            : line.previousUnitCost;
      // Dòng tự do không có giá vốn: không tính biên của dòng, không "thiếu giá vốn"; doanh thu của nó không vào biên cả báo giá.
      const free = isQuoteFreeMaterialId(line.materialId);
      const cost = free ? { estUnitCost: null, estCost: 0, margin: null, costMissing: false } : costLine(pricedLine, unitCost, line.materialKind);
      return {
        id: line.id,
        lineNo: index + 1,
        materialId: line.materialId,
        materialCode: line.materialCode,
        materialName: line.materialName,
        unit: pricedLine.unit,
        materialKind: line.materialKind,
        category: pricedLine.category,
        quantity: pricedLine.quantity,
        listPrice: pricedLine.listPrice,
        priceSource: pricedLine.priceSource,
        priceReferenceId: pricedLine.priceReferenceId,
        priceReferenceCode: pricedLine.priceReferenceCode,
        appliedPolicies: pricedLine.appliedPolicies,
        policyPercent: pricedLine.policyPercent,
        discountPercent: pricedLine.discountPercent,
        cappedAt: pricedLine.cappedAt,
        // Giá của dòng tự do là giá bán nhập vào, không phải ghi đè giá nên không kéo yêu cầu duyệt "có ghi đè".
        overridden: free ? false : pricedLine.overridden,
        overrideUnitPrice: line.overrideUnitPrice,
        overrideDiscountPercent: line.overrideDiscountPercent,
        overrideVatRate: line.overrideVatRate,
        unitPrice: pricedLine.unitPriceAfterDiscount,
        grossAmount: pricedLine.grossAmount,
        discountAmount: pricedLine.discountAmount,
        vatRate: pricedLine.vatRate,
        lineAmount: pricedLine.lineAmount,
        vatAmount: pricedLine.vatAmount,
        lineTotal: pricedLine.lineTotal,
        estUnitCost: cost.estUnitCost,
        estCost: cost.estCost,
        margin: cost.margin,
        plantName: line.plantName,
        voltageKv: line.voltageKv,
        deviceName: line.deviceName,
      };
    });
    const totals = quoteTotals(
      adjusted.totals,
      records.map((record) => ({
        estUnitCost: record.estUnitCost,
        estCost: record.estCost,
        margin: record.margin,
        costMissing: isCostMissing(record),
      })),
      shipping.cost,
      freeRevenueOf(records, adjusted.totals.netAmount),
    );
    return {
      validUntil: next.validUntil,
      priceDate: next.priceDate,
      pricedOn: date,
      priceListId: next.priceListId,
      note: next.note,
      shipping,
      totals,
      lines: records,
      ...(next.code ? { code: next.code } : {}),
      form: {
        ...next.form,
        orderDiscountTotal: adjusted.orderDiscount.amount,
        orderTaxTotal: adjusted.orderTax.amount,
        feesAmount: adjusted.feesAmount,
      },
    };
  }

  /**
   * Dòng tự do (không có trong danh mục Kho): tên, đơn vị tính, số lượng và đơn giá (giá bán, không chiết khấu), thuế suất
   * tuỳ chọn. Mang mã giả `QUOTE_FREE_LINE_ID_PREFIX...` (duy nhất, không có ở Kho), loại `SERVICE` (không tồn kho, không
   * xuất kho), mã hàng rỗng, không giá vốn.
   */
  private freeLine(request: SaveQuoteLineRequest, id: string, materialId: string): LineDraft {
    const name = freeNameOf(request.freeName);
    const unit = request.unit ? requiredText(request.unit, 50, 'đơn vị tính') : '';
    if (!unit) throw new CrmValidationError('UNIT_REQUIRED', 'Vui lòng nhập đơn vị tính.');
    if (request.overrideUnitPrice === undefined || request.overrideUnitPrice === null || (request.overrideUnitPrice as unknown) === '') {
      throw new CrmValidationError('PRICE_REQUIRED', 'Vui lòng nhập đơn giá cho dòng tự do.');
    }
    if (request.overrideDiscountPercent !== undefined && request.overrideDiscountPercent !== null) {
      throw new CrmValidationError('LINE_DISCOUNT_NOT_ALLOWED', 'Dòng tự do nhập giá bán, không có chiết khấu theo dòng.');
    }
    return {
      id,
      materialId,
      materialCode: '',
      materialName: name,
      unit,
      materialKind: 'SERVICE',
      category: null,
      quantity: quantityOf(request.quantity),
      ...overridesOf(request, { overrideUnitPrice: null, overrideDiscountPercent: null, overrideVatRate: null }),
      previousUnitCost: null,
      ...devicesOf(request, NO_DEVICE),
    };
  }

  private async newLine(tenantId: string, request: SaveQuoteLineRequest, id: string): Promise<LineDraft> {
    if (request?.freeName !== undefined && request.freeName !== null) {
      return this.freeLine(request, id, `${QUOTE_FREE_LINE_ID_PREFIX}${randomBytes(6).toString('hex')}`);
    }
    if (!isUuid(request?.materialId)) throw new CrmValidationError('INVALID_LINE', 'Vui lòng chọn mặt hàng.');
    const materialId = request.materialId.toLowerCase();
    const material = (await this.catalog.materials(tenantId, [materialId])).get(materialId);
    if (!material) {
      throw new CrmValidationError('MATERIAL_NOT_FOUND', 'Mặt hàng không có trong danh mục Kho.');
    }
    const unit = request.unit ? requiredText(request.unit, 50, 'đơn vị tính') : material.unit;
    if (!unit) throw new CrmValidationError('UNIT_REQUIRED', 'Vui lòng nhập đơn vị tính.');
    return {
      id,
      materialId,
      materialCode: material.code,
      materialName: material.name,
      unit,
      materialKind: material.kind ?? 'STOCK',
      category: material.category,
      quantity: quantityOf(request.quantity),
      ...overridesOf(request, { overrideUnitPrice: null, overrideDiscountPercent: null, overrideVatRate: null }),
      previousUnitCost: null,
      ...devicesOf(request, NO_DEVICE),
    };
  }

  /** Tồn khả dụng hiện tại cho từng dòng hàng tồn kho; Kho lỗi thì để trống, không chặn xem báo giá. */
  private async withStock(tenantId: string, version: QuoteVersion): Promise<QuoteVersion> {
    const ids = [...new Set(version.lines.filter((line) => line.materialKind !== 'SERVICE').map((line) => line.materialId))];
    if (!ids.length) return version;
    const known = await this.catalog.materials(tenantId, ids).catch(() => new Map<string, CatalogMaterial>());
    return {
      ...version,
      lines: version.lines.map((line) => ({
        ...line,
        availableStock: line.materialKind === 'SERVICE' ? null : (known.get(line.materialId)?.totalAvailable ?? null),
      })),
    };
  }

  /** Cấp trên gần nhất của người gửi; Tenant Core lỗi thì không báo ai (không chặn việc gửi duyệt). */
  private async superiors(tenantId: string, userId: string): Promise<string[]> {
    try {
      return computeNearestSuperiorUserIds(await this.reportingLines.snapshot(tenantId), userId);
    } catch {
      return [];
    }
  }

  private ref(quote: EditableQuote, revision: unknown): QuoteVersionRef {
    const expected = revisionOf(revision);
    if (expected !== quote.version.revision) {
      throw new CrmConflictError('STALE_VERSION', 'Báo giá vừa được người khác cập nhật. Vui lòng tải lại rồi sửa tiếp.');
    }
    return {
      versionId: quote.version.id,
      versionNo: quote.version.versionNo,
      status: quote.version.status,
      revision: expected,
    };
  }

  /**
   * Báo giá theo phạm vi: `write` (mặc định, lối ghi và đọc lại sau ghi) giữ phạm vi cũ, báo giá chỉ thấy nhờ phạm vi
   * nhánh thì 403; `read` mở theo phạm vi xem theo nhánh `crm.opportunity`.
   */
  private async require(actor: CrmActor, id: string, versionNo?: number, mode: 'read' | 'write' = 'write'): Promise<QuoteDetail> {
    if (!isUuid(id)) throw new CrmNotFoundError(QUOTE_NOT_FOUND);
    const scope = mode === 'read' ? (await this.scopes.access(actor, 'crm.opportunity')).read : await this.scopes.resolve(actor);
    const detail = await this.quotes.getQuote(actor.tenantId, scope, id, versionNo);
    if (detail) return detail;
    if (mode === 'write') await this.assertNotBranchOnly(actor, id);
    else {
      const granted = await this.approverDetail(actor, id, versionNo);
      if (granted) return granted;
    }
    throw new CrmNotFoundError(versionNo ? 'Không tìm thấy phiên bản báo giá.' : QUOTE_NOT_FOUND);
  }

  private async requireEditable(actor: CrmActor, id: string, versionNo: number): Promise<EditableQuote> {
    if (!isUuid(id)) throw new CrmNotFoundError(QUOTE_NOT_FOUND);
    const scope = await this.scopes.resolve(actor);
    const quote = await this.quotes.loadForEdit(actor.tenantId, scope, id, versionNo);
    if (quote) return quote;
    await this.assertNotBranchOnly(actor, id);
    throw new CrmNotFoundError('Không tìm thấy phiên bản báo giá.');
  }

  /** Lối ghi không thấy báo giá: thấy được nhờ phạm vi nhánh thì 403 "chỉ được xem". */
  private assertNotBranchOnly(actor: CrmActor, id: string): Promise<void> {
    return this.scopes.assertNotBranchOnly(actor, 'crm.opportunity', (read) => this.quotes.getQuote(actor.tenantId, read, id));
  }
}

const COST_REASON_CODES: readonly string[] = ['MARGIN_BELOW_MIN', 'COST_UNKNOWN', 'PLAN_DEVIATION'];
const COST_REASON_HIDDEN = 'Chi tiết liên quan giá vốn, lợi nhuận không hiển thị với quyền của bạn.';

/** Giữ mã lý do (để biết cần duyệt) nhưng bỏ chữ có số giá vốn, biên khi người xem không có quyền. */
export function maskCostReasons(reasons: readonly QuoteApprovalReason[], costVisible: boolean): QuoteApprovalReason[] {
  if (costVisible) return [...reasons];
  return reasons.map((reason) => (COST_REASON_CODES.includes(reason.code) ? { code: reason.code, message: COST_REASON_HIDDEN } : reason));
}

/** Chữ lý do cho thông báo, nhật ký gửi cho người khác: lý do về giá vốn, biên bỏ số, chỉ nêu có vấn đề (người nhận mở báo giá để xem số theo quyền của mình). */
const COST_REASON_NOTICE: Readonly<Record<string, string>> = {
  MARGIN_BELOW_MIN: 'Biên lợi nhuận dưới mức tối thiểu (xem chi tiết trên báo giá).',
  COST_UNKNOWN: 'Có dòng hàng chưa có giá vốn ước tính (xem chi tiết trên báo giá).',
  PLAN_DEVIATION: 'Phương án kinh doanh lệch so với bản đã duyệt (xem chi tiết trên báo giá).',
};
export function noticeReasonText(reason: QuoteApprovalReason): string {
  return COST_REASON_NOTICE[reason.code] ?? reason.message;
}

/** Ẩn giá vốn, lợi nhuận, biên của phiên bản cho người không có quyền xem (TC-BP-09); đặt cờ `costHidden`. */
function hideCost(version: QuoteVersion): QuoteVersion {
  return {
    ...version,
    costHidden: true,
    approvalReasons: maskCostReasons(version.approvalReasons, false),
    totals: { ...version.totals, estCost: 0, profit: 0, marginPercent: null },
    lines: version.lines.map((line) => ({ ...line, estUnitCost: null, estCost: 0, margin: null })),
  };
}

/** `beforeLineNo` gửi lên: không có là thêm cuối (`null`); có thì phải là số nguyên dương. */
function beforeLineNoOf(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) throw linePositionInvalid(value);
  return value;
}

/** Chỉ giữ các trường không cho biết chứng từ, khách, người phụ trách. */
function anonymousPrice(item: QuotePriceHistoryItem): QuotePriceHistoryItem {
  return {
    source: item.source,
    at: item.at,
    quantity: item.quantity,
    unit: item.unit,
    unitPrice: item.unitPrice,
    closed: item.closed,
    orderDiscounted: item.orderDiscounted,
  };
}

/** Báo giá không còn Nháp mà thao tác chỉ dành cho Nháp (không sinh phiên bản mới). */
function quoteNotDraft(status: QuoteStatus): CrmConflictError {
  return new CrmConflictError('QUOTE_NOT_DRAFT', `Báo giá ở trạng thái "${QUOTE_STATUS_LABELS[status]}", không sửa được.`);
}

/** Sắp lại dòng theo `sequence`: phải đủ id của mọi dòng, mỗi id một lần; sai thì 400 `LINE_ORDER_INVALID`. */
export function reorderLines<T extends { readonly id: string }>(lines: readonly T[], sequence: unknown): T[] {
  const byId = new Map(lines.map((line) => [line.id, line]));
  const next: T[] = [];
  for (const id of Array.isArray(sequence) ? sequence : []) {
    const line = byId.get(id);
    if (!line) throw lineOrderInvalid();
    byId.delete(id);
    next.push(line);
  }
  if (!Array.isArray(sequence) || byId.size) throw lineOrderInvalid();
  return next;
}

function lineOrderInvalid(): CrmValidationError {
  return new CrmValidationError(
    QUOTE_LINE_ORDER_INVALID_CODE,
    'Thứ tự dòng không khớp với các dòng hiện có của báo giá. Tải lại báo giá rồi thử lại.',
  );
}

function linePositionInvalid(value: unknown): CrmValidationError {
  return new CrmValidationError(
    QUOTE_LINE_POSITION_INVALID_CODE,
    typeof value === 'number' && Number.isInteger(value)
      ? `Không chèn được: báo giá không có dòng số ${value}. Tải lại báo giá rồi thử lại.`
      : 'Vị trí chèn phải là số thứ tự của một dòng trong báo giá.',
  );
}

function lineErrorOf(line: number, input: unknown, error: CrmValidationError): QuoteLineError {
  const materialId = (input as { materialId?: unknown } | undefined)?.materialId;
  return { line, materialId: typeof materialId === 'string' ? materialId : null, code: error.code, message: error.message };
}

function linesInvalid(errors: readonly QuoteLineError[]): CrmValidationError {
  const lines = errors.map((entry) => entry.line).join(', ');
  return new CrmValidationError(
    QUOTE_LINES_INVALID_CODE,
    `Có ${errors.length} dòng không hợp lệ (dòng ${lines}), chưa thêm dòng nào vào báo giá.`,
    { errors },
  );
}

/** Báo giá tạo từ phiếu khối lượng Testinghub: nội dung và trạng thái theo phiếu, sửa trên Testinghub (409). */
export function assertNotFromTestinghub(origin: string | null | undefined): void {
  if (origin === 'EXTERNAL') {
    throw new CrmConflictError(
      'QUOTE_MANAGED_BY_TESTINGHUB',
      'Báo giá tạo từ phiếu khối lượng Testinghub; sửa, chốt, huỷ trên Testinghub.',
    );
  }
}

/** Phần không đổi của phiên bản (trường theo mẫu, hạn, vận chuyển...) khi ghi lại dòng; dùng cả cho đường ghi từ hệ ngoài. */
export function currentQuoteChange(quote: EditableQuote): Omit<QuoteChange, 'lines'> {
  return unchanged(quote);
}

function unchanged(quote: EditableQuote): Omit<QuoteChange, 'lines'> {
  const version = quote.version;
  const form = version.form;
  const input = (amount: typeof form.orderDiscount): QuoteOrderAmountInput =>
    amount.inputKind === 'PERCENT'
      ? { percent: amount.percent, amount: null }
      : amount.inputKind === 'AMOUNT'
        ? { percent: null, amount: amount.amount }
        : EMPTY_ORDER_AMOUNT;
  return {
    validUntil: version.validUntil,
    priceDate: version.priceDate,
    priceListId: version.priceListId,
    note: version.note,
    shipping: version.shipping,
    form: {
      quoteName: form.quoteName,
      quoteDate: form.quoteDate,
      templateId: form.templateId,
      quoteTypeId: form.quoteTypeId,
      discountMode: form.discountMode,
      taxMode: form.taxMode,
      orderDiscount: input(form.orderDiscount),
      orderTax: input(form.orderTax),
      fees: form.fees,
      customFields: form.customFields,
      extraFields: form.extraFields,
      lineColumns: form.lineColumns,
      lineValues: cellsOf(version.lines),
      lineHidden: form.hiddenLineColumns,
      lineOrder: form.lineColumnOrder,
      organizationId: form.organizationId,
      seller: form.seller,
    },
  };
}

/** Giá trị ô của cột thêm nhanh theo id dòng (từ `QuoteLine.extraValues`). */
function cellsOf(lines: readonly { readonly id: string; readonly extraValues?: LineCellValues[string] }[]): LineCellValues {
  const cells: Record<string, LineCellValues[string]> = {};
  for (const line of lines) if (line.extraValues && Object.keys(line.extraValues).length) cells[line.id] = line.extraValues;
  return cells;
}

const EMPTY_ORDER_AMOUNT: QuoteOrderAmountInput = { percent: null, amount: null };

function codeExists(): CrmConflictError {
  return new CrmConflictError('QUOTE_CODE_EXISTS', 'Mã báo giá đã tồn tại. Vui lòng nhập mã khác hoặc bấm sinh lại.');
}

/** Chiết khấu hoặc thuế tổng đơn từ request: `null` là xoá; tiền nguyên đồng, phần trăm tối đa 4 chữ số thập phân. */
function orderAmountOf(value: QuoteOrderAmountInput | null, label: string): QuoteOrderAmountInput {
  if (value === null) return EMPTY_ORDER_AMOUNT;
  if (typeof value !== 'object') throw new CrmValidationError('INVALID', `${label.charAt(0).toUpperCase()}${label.slice(1)} không hợp lệ.`);
  const read = (input: unknown, max: number, name: string, decimals: number): number | null =>
    input === undefined || input === null || input === '' ? null : boundedNumber(input, 0, max, name, decimals);
  const percent = read(value.percent, 100, `${label} theo phần trăm`, 4);
  const amount = read(value.amount, AMOUNT_MAX, `${label} theo số tiền`, 0);
  if (percent !== null && amount !== null) {
    throw new CrmValidationError('ORDER_AMOUNT_CONFLICT', `Chỉ nhập ${label} theo phần trăm hoặc theo số tiền, không nhập cả hai.`);
  }
  return { percent, amount };
}

/** Các khoản phí trên hợp đồng: thay toàn bộ danh sách; tiền nguyên đồng. */
function feesOf(value: unknown): QuoteFee[] {
  if (!Array.isArray(value)) throw new CrmValidationError('INVALID', 'Danh sách phí không hợp lệ.');
  if (value.length > QUOTE_FEES_MAX) {
    throw new CrmValidationError('TOO_MANY_FEES', `Mỗi báo giá tối đa ${QUOTE_FEES_MAX} khoản phí.`);
  }
  return value.map((fee: { feeType?: unknown; amount?: unknown }, index) => {
    if (!fee || typeof fee !== 'object') throw new CrmValidationError('INVALID', `Khoản phí ${index + 1} không hợp lệ.`);
    return {
      feeType: requiredText(fee.feeType, 200, `loại phí của khoản ${index + 1}`),
      amount: boundedNumber(fee.amount, 0, AMOUNT_MAX, `số tiền phí của khoản ${index + 1}`, 0),
    };
  });
}

function quantityOf(value: unknown): number {
  const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof number !== 'number' || !Number.isFinite(number) || number <= 0) {
    throw new CrmValidationError('INVALID_QUANTITY', 'Số lượng phải lớn hơn 0.');
  }
  return boundedNumber(number, 0, QUANTITY_MAX, 'số lượng', 3);
}

interface LineOverrides {
  overrideUnitPrice: number | null;
  overrideDiscountPercent: number | null;
  overrideVatRate: number | null;
}

function overridesOf(request: SaveQuoteLineRequest, current: LineOverrides): LineOverrides {
  const read = (value: unknown, max: number, label: string, decimals: number, fallback: number | null) =>
    value === undefined ? fallback : value === null || value === '' ? null : boundedNumber(value, 0, max, label, decimals);
  const overrideUnitPrice = read(request.overrideUnitPrice, AMOUNT_MAX, 'đơn giá ghi đè', 2, current.overrideUnitPrice);
  const overrideDiscountPercent = read(
    request.overrideDiscountPercent,
    100,
    'chiết khấu ghi đè',
    4,
    current.overrideDiscountPercent,
  );
  if (overrideUnitPrice !== null && overrideDiscountPercent !== null) {
    throw new CrmValidationError('OVERRIDE_CONFLICT', 'Chỉ ghi đè đơn giá hoặc chiết khấu, không ghi đè cả hai.');
  }
  const overrideVatRate = read(request.overrideVatRate, 100, 'thuế suất sửa tay', 2, current.overrideVatRate);
  return { overrideUnitPrice, overrideDiscountPercent, overrideVatRate };
}

/**
 * Thiết bị của dòng từ request: vắng là giữ `current`; `null` hoặc chuỗi rỗng là xoá. Cấp áp là số kV không âm, tối đa 2
 * chữ số thập phân.
 */
function devicesOf(request: SaveQuoteLineRequest, current: LineDevice): LineDevice {
  const text = (value: unknown, label: string, fallback: string | null) =>
    value === undefined ? fallback : optionalText(value, QUOTE_LINE_DEVICE_TEXT_MAX, label);
  const voltage = request.voltageKv;
  return {
    plantName: text(request.plantName, 'nhà máy', current.plantName),
    voltageKv:
      voltage === undefined
        ? current.voltageKv
        : voltage === null || (voltage as unknown) === ''
          ? null
          : boundedNumber(voltage, 0, 999_999, 'cấp điện áp (kV)', 2),
    deviceName: text(request.deviceName, 'thiết bị', current.deviceName),
  };
}

function shippingOf(value: UpdateQuoteVersionRequest['shipping']): QuoteShipping {
  if (!value) return { amount: 0, vatRate: 10, cost: 0 };
  const amount = boundedNumber(value.amount ?? 0, 0, AMOUNT_MAX, 'phí vận chuyển', 2);
  const vatRate =
    value.vatRate === undefined || value.vatRate === null ? 10 : boundedNumber(value.vatRate, 0, 100, 'thuế suất phí vận chuyển', 2);
  // Không nhập chi phí thì coi chi phí bên bán chịu bằng phí thu của khách (thu hộ, không lời không lỗ).
  const cost = value.cost === undefined || value.cost === null ? amount : boundedNumber(value.cost, 0, AMOUNT_MAX, 'chi phí vận chuyển', 2);
  return { amount, vatRate, cost };
}

/** Trạng thái hiển thị cho danh sách: dùng khi lọc. */
export function isOpenQuoteStatus(status: QuoteStatus): boolean {
  return !['ACCEPTED', 'DECLINED', 'EXPIRED', 'SUPERSEDED'].includes(status);
}

/** Tên dòng tự do: bắt buộc, bỏ ký tự điều khiển, gộp khoảng trắng, tối đa `QUOTE_FREE_LINE_NAME_MAX` ký tự. */
function freeNameOf(value: unknown): string {
  const name = typeof value === 'string' ? cleanText(value).replace(/\s+/g, ' ').trim() : '';
  if (!name) throw new CrmValidationError('REQUIRED', 'Vui lòng nhập tên hàng hoá, dịch vụ.');
  if (name.length > QUOTE_FREE_LINE_NAME_MAX) {
    throw new CrmValidationError('TOO_LONG', `Tên hàng hoá, dịch vụ tối đa ${QUOTE_FREE_LINE_NAME_MAX} ký tự.`);
  }
  return name;
}

/**
 * Doanh thu của dòng tự do (không có giá vốn) để loại khỏi biên và lợi nhuận cả báo giá: thành tiền các dòng tự do, quy theo
 * tiền hàng sau chiết khấu tổng đơn (`netAmount`) để mẫu chiết khấu theo tổng đơn không lệch.
 */
function freeRevenueOf(records: readonly Pick<QuoteLineRecord, 'materialId' | 'lineAmount'>[], netAmount: number): number {
  const all = records.reduce((sum, record) => sum + record.lineAmount, 0);
  if (all <= 0) return 0;
  const free = records.filter((record) => isQuoteFreeMaterialId(record.materialId)).reduce((sum, record) => sum + record.lineAmount, 0);
  return Math.min(netAmount, Math.round((free * netAmount) / all));
}
