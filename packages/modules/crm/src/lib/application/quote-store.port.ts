import type {
  NewQuoteReview,
  QuoteReviewEntry,
  QuoteListQuery,
  ApprovalBinding,
  ApprovalKind,
  CrmPage,
  CrmQuoteApprovalRequestedPayload,
  ProcedureDefinitionOption,
  QuoteApprovalReason,
  QuoteAdjustmentMode,
  QuoteApprovalSettings,
  QuoteCustomFields,
  QuoteExtraField,
  QuoteDetail,
  QuoteFee,
  QuoteOrderAmountInput,
  QuoteLine,
  QuoteLineColumn,
  QuoteSeller,
  QuoteShipping,
  QuoteStatus,
  QuoteSummary,
  QuoteTotals,
  QuotePriceHistoryItem,
  QuoteVersion,
  QuoteExternalInboundItem,
} from '@enterprise-platform/contracts-crm';
import type { ActiveApprovalFlowRef, ManagedDefinitionRequest, ProcedureStepOverview } from './approval-flow.port.js';
import type { PlanAttachment } from './business-plan-store.port.js';
import type { KeysetCursor } from '../domain/pagination.js';
import type { LineCellValues } from '../domain/line-extras.js';
import type { QuoteEditPlan } from '../domain/quote.js';
import type { CrmDataScope } from './data-scope.js';
import type { CrmSourceSummary } from '../domain/procedure-source-summary.js';

/**
 * Port của báo giá (GĐ3b): lưu trữ, cấu hình duyệt, client Quy trình và việc
 * tạo phiên duyệt sau khi gửi.
 *
 * Hàm đọc nhận `scope` và lọc theo người phụ trách báo giá; ngoài phạm vi đọc
 * ra `undefined` như không có. Hàm ghi khoá dòng báo giá rồi so lại phiên bản,
 * trạng thái và `revision` service đã đọc: lệch thì 409, không ghi đè.
 */

export const CRM_QUOTE_STORE = Symbol('CRM_QUOTE_STORE');
export const CRM_QUOTE_SETTINGS_STORE = Symbol('CRM_QUOTE_SETTINGS_STORE');
export const CRM_PROCEDURE_CLIENT = Symbol('CRM_PROCEDURE_CLIENT');
export const CRM_APPROVAL_LINKS = Symbol('CRM_APPROVAL_LINKS');

/** Tra giá gần đây của một mặt hàng; `system: false` thì không tra nhóm hệ thống. */
export interface PriceHistoryQuery {
  /** Báo giá đang lập: không tự gợi ý giá của mình. */
  readonly quoteId: string;
  readonly customerId: string;
  readonly materialId: string;
  readonly system: boolean;
}

/** Bản đầy đủ của store; service bỏ trường theo mức hiển thị trước khi trả. */
export type PriceHistoryRecord = Required<QuotePriceHistoryItem>;

export interface QuoteFilter {
  readonly tracking?: QuoteListQuery['tracking'];
  readonly q?: string;
  readonly status?: QuoteStatus;
  readonly customerId?: string;
  readonly opportunityId?: string;
  readonly ownerUserId?: string;
  /** Chỉ các báo giá này (bộ lọc "Cần tôi duyệt"); mảng rỗng là không có báo giá nào. */
  readonly ids?: readonly string[];
  /** Chỉ báo giá gắn được vào hợp đồng mới: khách chấp nhận, chưa chuyển hay gắn hợp đồng. */
  readonly contractLinkable?: boolean;
  readonly cursor?: KeysetCursor;
  /** Phân trang theo số trang (bỏ qua `cursor`). */
  readonly page?: number;
  /** `key` hoặc `-key`, chỉ dùng khi có `page`; store tra khoá trong cột được phép. */
  readonly sort?: string;
  readonly limit: number;
}

/** Phần đầu báo giá cần để sửa và tính giá. */
export interface QuoteHead {
  readonly id: string;
  readonly code: string;
  readonly opportunityId: string | null;
  readonly customerId: string;
  readonly customerName: string;
  readonly customerGroupId: string | null;
  readonly ownerUserId: string;
  readonly status: QuoteStatus;
  readonly currentVersion: number;
  /** `EXTERNAL`: báo giá tạo từ phiếu Testinghub, chỉ sửa bên đó. */
  readonly externalOrigin?: 'ERP' | 'EXTERNAL' | null;
}

export interface EditableQuote {
  readonly head: QuoteHead;
  readonly version: QuoteVersion;
}

/** Mẫu, loại và chế độ chọn lúc lập báo giá (GĐI); rỗng thì store dùng mẫu và loại mặc định. */
export interface NewQuoteForm {
  readonly templateId: string | null;
  readonly quoteTypeId: string | null;
  readonly discountMode: QuoteAdjustmentMode;
  readonly taxMode: QuoteAdjustmentMode;
}

export interface NewQuoteRecord {
  readonly opportunityId: string | null;
  readonly customerId: string;
  readonly ownerUserId: string;
  readonly validUntil: string | null;
  readonly note: string | null;
  /** Mã nhập tay; rỗng thì sinh theo mẫu mã đã cấu hình. Trùng mã: 409. */
  readonly code?: string | null;
  /** Rỗng: `Báo giá <mã>`. */
  readonly quoteName?: string | null;
  readonly quoteDate?: string | null;
  readonly form?: NewQuoteForm | null;
  /** Giá trị trường tuỳ biến đã kiểm (P2I-06). */
  readonly customFields?: QuoteCustomFields;
  /** Trường thêm nhanh đã kiểm. */
  readonly extraFields?: readonly QuoteExtraField[];
  /** Cột thêm nhanh của bảng dòng hàng đã kiểm (báo giá mới chưa có dòng nên chưa có giá trị ô). */
  readonly lineColumns?: readonly QuoteLineColumn[];
  /** Cột chuẩn tắt và thứ tự cột của báo giá mới (từ bố cục đã lưu của người lập); không có là mặc định. */
  readonly lineHidden?: readonly string[];
  readonly lineOrder?: readonly string[];
  /**
   * Tổ chức báo giá đã chọn và thông tin chữ của nó (plan mục 16). Không có (`undefined`, ví dụ báo giá tự tạo khi cơ
   * hội sang giai đoạn Báo giá): store chọn tổ chức mặc định đang bật và chép thông tin của nó.
   */
  readonly organization?: QuoteOrganizationInput;
  /** Bảng giá đã chọn (đã kiểm còn áp dụng); rỗng thì chọn sau, chưa chọn thì chưa thêm được dòng. */
  readonly priceListId?: string | null;
}

/** Tổ chức báo giá trên phiên bản: id (rỗng là không chọn) và thông tin chữ in lên báo giá (rỗng là không có). */
export interface QuoteOrganizationInput {
  readonly organizationId: string | null;
  readonly seller: QuoteSeller | null;
}

/** Dòng đã tính giá, giá vốn, sẵn sàng ghi. */
export type QuoteLineRecord = Omit<QuoteLine, 'availableStock'> & { readonly priceReferenceId: string | null };

/** Trường theo mẫu của phiên bản (phần người dùng nhập); số đã tính nằm ở `QuoteFormWrite`. */
export interface QuoteFormInput {
  readonly quoteName: string | null;
  readonly quoteDate: string | null;
  readonly templateId: string | null;
  readonly quoteTypeId: string | null;
  readonly discountMode: QuoteAdjustmentMode;
  readonly taxMode: QuoteAdjustmentMode;
  /** Phần trăm hoặc số tiền, tối đa một trong hai khác rỗng. */
  readonly orderDiscount: QuoteOrderAmountInput;
  readonly orderTax: QuoteOrderAmountInput;
  readonly fees: readonly QuoteFee[];
  /** Giá trị trường tuỳ biến của phiên bản (đã gộp, đã kiểm). */
  readonly customFields: QuoteCustomFields;
  /** Trường thêm nhanh của phiên bản (đã kiểm, đúng thứ tự). */
  readonly extraFields: readonly QuoteExtraField[];
  /** Cột thêm nhanh của bảng dòng hàng (đã kiểm, đúng thứ tự) và giá trị ô theo id dòng rồi id cột (đã gỡ ô của dòng, cột không còn). */
  readonly lineColumns: readonly QuoteLineColumn[];
  readonly lineValues: LineCellValues;
  /** Khoá cột chuẩn của bảng dòng hàng bị tắt ở báo giá này. */
  readonly lineHidden: readonly string[];
  /** Thứ tự cột (`std:<khoá>` và id cột thêm nhanh); chỉ lưu khi khác mặc định. */
  readonly lineOrder: readonly string[];
  /** Tổ chức báo giá và thông tin chữ của nó (plan mục 16); phiên bản mới chép từ phiên bản trước. */
  readonly organizationId: string | null;
  readonly seller: QuoteSeller | null;
}

export interface QuoteFormWrite extends QuoteFormInput {
  readonly orderDiscountTotal: number;
  readonly orderTaxTotal: number;
  readonly feesAmount: number;
}

export interface QuoteVersionWrite {
  readonly priceParts?: QuoteVersion['priceParts'];
  readonly review?: NewQuoteReview;
  /** Đổi mã báo giá (chỉ khi sửa tại chỗ ở Nháp); rỗng là giữ. */
  readonly code?: string | null;
  readonly form: QuoteFormWrite;
  readonly validUntil: string | null;
  readonly priceDate: string | null;
  readonly pricedOn: string | null;
  /** Bảng giá của phiên bản; phiên bản mới chép từ phiên bản trước. */
  readonly priceListId: string | null;
  readonly note: string | null;
  readonly shipping: QuoteShipping;
  readonly totals: QuoteTotals;
  readonly lines: readonly QuoteLineRecord[];
}

/** Phiên bản service đã đọc; store so lại trong transaction. */
export interface QuoteVersionRef {
  readonly versionId: string;
  readonly versionNo: number;
  readonly status: QuoteStatus;
  readonly revision: number;
}

export interface QuoteSubmission {
  readonly outcome: 'APPROVED' | 'PENDING';
  readonly reasons: readonly QuoteApprovalReason[];
  /** Ghi chú vào lịch sử khi duyệt thẳng (`APPROVED`); rỗng: "Không vượt ngưỡng duyệt, duyệt thẳng". */
  readonly approvedNote?: string | null;
  /** Có khi duyệt qua Quy trình: tạo liên kết chờ worker tạo phiên. */
  readonly procedure: { readonly definitionId: string; readonly title: string } | null;
  /** Sự kiện báo cần duyệt (khi `PENDING`). */
  readonly approvalRequested: Omit<CrmQuoteApprovalRequestedPayload, 'mode'> | null;
  /** PAKD đang soạn đính vào hồ sơ duyệt: khoá và mở vòng duyệt trong cùng transaction (chỉ khi `PENDING`). */
  readonly businessPlan?: PlanAttachment | null;
  /** Báo giá bắt buộc PAKD: PAKD đã duyệt của phiên bản, kiểm lại trong transaction. */
  readonly requiredPlan?: { readonly planId: string; readonly expectedVersion: number } | null;
}

export interface QuoteTransition {
  readonly from: QuoteStatus;
  readonly to: Exclude<QuoteStatus, 'DRAFT' | 'PENDING' | 'SUPERSEDED' | 'EXPIRED'>;
  /** Tên thao tác ghi nhật ký: `approve`, `reject`, `send`, `accept`, `decline`. */
  readonly action: string;
  readonly reason: string | null;
}

/** Liên kết Quy trình của báo giá sắp xoá, đã tạm đóng (`CLOSED`) để kết quả đến giữa chừng không áp vào báo giá. */
export interface QuoteDeletionLink {
  readonly id: string;
  /** Hồ sơ đã tạo bên Quy trình; rỗng là chưa tạo (không cần huỷ). */
  readonly instanceId: string | null;
  /** Trạng thái trước khi đóng, để mở lại nếu không huỷ được hồ sơ. */
  readonly previousStatus: string;
}

export interface QuoteDeletion {
  readonly code: string;
  readonly links: readonly QuoteDeletionLink[];
}

export interface QuoteStore {
  reviews(tenantId: string, quoteId: string): Promise<QuoteReviewEntry[]>;
  addReview(tenantId: string, quoteId: string, base: QuoteVersionRef, review: NewQuoteReview, actorId: string): Promise<void>;
  listQuotes(tenantId: string, scope: CrmDataScope, filter: QuoteFilter): Promise<CrmPage<QuoteSummary>>;
  /**
   * Bước 1 của xoá báo giá: khoá báo giá, kiểm còn xoá được (một phiên bản, Nháp hoặc Chờ duyệt, chưa chuyển đơn), tạm
   * đóng các liên kết Quy trình còn mở của báo giá và PAKD. Đang gửi sang Quy trình (liên kết đang giữ lease) thì 409.
   */
  prepareDelete(tenantId: string, quoteId: string): Promise<QuoteDeletion>;
  /** Không huỷ được hồ sơ Quy trình: mở lại các liên kết đã tạm đóng. */
  reopenDeletionLinks(tenantId: string, links: readonly QuoteDeletionLink[]): Promise<void>;
  /** Bước 2: kiểm lại rồi xoá hẳn báo giá (dòng hàng, PAKD, người theo dõi, liên kết, tài liệu), ghi nhật ký. */
  deleteQuote(tenantId: string, quoteId: string, actorId: string, reason: string): Promise<void>;
  /** Báo giá kèm phiên bản `versionNo` (mặc định phiên bản hiện tại), danh sách phiên bản, lịch sử. */
  /** Tên trường thêm nhanh đã dùng ở các báo giá của công ty (gợi ý khi gõ), dùng nhiều trước. */
  extraFieldLabels(tenantId: string): Promise<{ label: string; count: number }[]>;
  getQuote(tenantId: string, scope: CrmDataScope, id: string, versionNo?: number): Promise<QuoteDetail | undefined>;
  loadForEdit(tenantId: string, scope: CrmDataScope, id: string, versionNo: number): Promise<EditableQuote | undefined>;
  /**
   * Giá gần đây của một mặt hàng, CỐ Ý không lọc theo phạm vi dữ liệu (Sales thấy giá của Sales khác): chỉ gọi sau khi
   * service đã kiểm người xem sửa được báo giá đang lập. Mỗi nhóm tối đa `QUOTE_PRICE_HISTORY_LIMIT`, mới nhất trước.
   */
  priceHistory(tenantId: string, query: PriceHistoryQuery): Promise<{ customer: PriceHistoryRecord[]; system: PriceHistoryRecord[] }>;
  /** Tạo báo giá cùng phiên bản 1 ở Nháp và nhật ký. Trả id. */
  createQuote(tenantId: string, record: NewQuoteRecord, actorId: string): Promise<string>;
  /**
   * Ghi phiên bản đã tính lại. `IN_PLACE`: thay dòng, tổng của phiên bản Nháp,
   * tăng `revision`. `NEW_VERSION`: phiên bản `base` sang Đã thay thế, sinh phiên
   * bản kế tiếp ở Nháp với nội dung `write`. Trả số phiên bản đã ghi.
   */
  saveVersion(
    tenantId: string,
    quoteId: string,
    base: QuoteVersionRef,
    plan: QuoteEditPlan,
    write: QuoteVersionWrite,
    actorId: string,
  ): Promise<number>;
  /** Nháp → Đã duyệt hoặc Chờ duyệt (kèm liên kết Quy trình). Trả id liên kết nếu có. */
  submit(tenantId: string, quoteId: string, base: QuoteVersionRef, submission: QuoteSubmission, actorId: string): Promise<string | null>;
  /** Duyệt, từ chối, gửi khách, khách chấp nhận, khách từ chối. */
  transition(tenantId: string, quoteId: string, base: QuoteVersionRef, transition: QuoteTransition, actorId: string): Promise<void>;
  /** Hoàn tác phản hồi của khách, đưa về Đã gửi khách; kiểm điều kiện sau khi khoá báo giá. */
  reopen(tenantId: string, quoteId: string, base: QuoteVersionRef, reason: string, actorId: string): Promise<void>;
  /** Chuyển Hết hạn các báo giá Đã duyệt, Đã gửi khách quá `today`; tối đa `limit` báo giá. Trả số đã chuyển. */
  expireDue(tenantId: string, today: string, limit: number): Promise<number>;
  /** Quy trình hỏi trước khi thu hồi phiên duyệt (`instanceId`, hoặc id liên kết). */
  reversalCheck(tenantId: string, instanceOrLinkId: string): Promise<{ allowed: boolean; reason?: string }>;
  /** Phiếu Testinghub chưa thành báo giá (chờ hoặc lỗi), mới đổi trước; chưa có bảng (migration 0044) thì rỗng. */
  externalInbound?(tenantId: string): Promise<QuoteExternalInboundItem[]>;
}

export interface QuoteSettingsStore {
  approvalSettings(tenantId: string): Promise<QuoteApprovalSettings>;
  saveApprovalSettings(tenantId: string, settings: QuoteApprovalSettings, actorId: string): Promise<void>;
  bindings(tenantId: string): Promise<ApprovalBinding[]>;
  binding(tenantId: string, kind: ApprovalKind): Promise<ApprovalBinding>;
  saveBinding(tenantId: string, binding: Omit<ApprovalBinding, 'updatedAt'>, actorId: string): Promise<void>;
  /**
   * Luồng duyệt Hoạt động của đối tượng (Quy trình duyệt trong Kinh doanh); có thì luồng quyết định ai duyệt và mọi lần
   * gửi duyệt đều đi theo luồng. Không có (client giả cũ, chưa tạo luồng) thì dùng cách duyệt theo ngưỡng như trước.
   */
  activeFlow?(tenantId: string, kind: ApprovalKind): Promise<ActiveApprovalFlowRef | undefined>;
}

export interface StartProcedureInstance {
  readonly definitionId: string;
  readonly title: string;
  readonly sourceType: CrmProcedureSourceType;
  readonly sourceId: string;
  readonly idempotencyKey: string;
  readonly initiatedBy: string;
  readonly autoCompleteInitiatorStep: boolean;
  /** Thông tin nguồn cho người duyệt (báo giá, PAKD); đã cắt theo giới hạn của Quy trình. */
  readonly sourceSummary?: CrmSourceSummary | null;
  /**
   * Giá trị thuộc tính cấp quy trình theo khoá `process:<mã>` cho điều kiện rẽ nhánh của luồng duyệt (Quy trình duyệt
   * trong Kinh doanh). Quy trình bỏ qua giá trị không còn dùng tới.
   */
  readonly attributeValues?: Readonly<Record<string, { readonly type: string; readonly value: unknown }>>;
  /** Người theo dõi hồ sơ: nhận thông báo kết quả, không có vai xử lý. */
  readonly observerIds?: readonly string[];
}

/** Nguồn phiên Quy trình của Bán hàng (`procedure_links.source_type`). */
export type CrmProcedureSourceType = 'crm_quote' | 'crm_order_credit' | 'crm_tender_plan' | 'crm_business_plan';

/** Phiên của người dùng, chuyển tiếp để Quy trình tự lọc quy trình người đó được thấy. */
export interface ForwardedSession {
  readonly cookie?: string;
  readonly authorization?: string;
  readonly csrf?: string;
}

/**
 * Client Quy trình qua API (không đọc `procedure_schema`). Lỗi hạ tầng (mạng,
 * 5xx, token) ném `CrmError` mã `PROCEDURE_UNAVAILABLE` (503); Quy trình từ
 * chối dữ liệu ném mã `PROCEDURE_REJECTED` (422) — không thử lại.
 */
export interface ProcedureClient {
  startInstance(tenantId: string, request: StartProcedureInstance): Promise<{ id: string; code: string | null }>;
  /** Định nghĩa đã công bố; chưa công bố hoặc không có thì 409. */
  publishedDefinition(tenantId: string, definitionId: string): Promise<ProcedureDefinitionOption>;
  listPublished(session: ForwardedSession, tenantId: string): Promise<ProcedureDefinitionOption[]>;
  /**
   * Bổ sung thông tin nguồn cho hồ sơ đã tạo (`PUT /v1/internal/instances/:id/source-summary`). `false` khi Quy trình
   * không nhận (route chưa có, dữ liệu sai, hồ sơ không còn): không hỏi lại. Lỗi hạ tầng ném 503 để lần sau thử lại.
   * Không có (client giả cũ) thì không bổ sung.
   */
  updateSourceSummary?(tenantId: string, instanceId: string, summary: CrmSourceSummary): Promise<boolean>;
  /**
   * Huỷ hồ sơ đang chạy khi xoá báo giá (`POST /v1/internal/instances/:id/cancel`): `cancelled` đã huỷ, `missing` Quy
   * trình không còn hồ sơ, `finished` hồ sơ đã kết thúc khác (đã duyệt, từ chối). Không có (client giả cũ) thì không
   * xoá được báo giá đang duyệt qua Quy trình.
   */
  cancelInstance?(
    tenantId: string,
    instanceId: string,
    input: { readonly reason: string; readonly actorUserId?: string; readonly actorName?: string },
  ): Promise<'cancelled' | 'missing' | 'finished'>;
  /**
   * Dựng và công bố định nghĩa cho một luồng duyệt của Kinh doanh (`POST /v1/internal/managed-definitions`); gọi lại cùng
   * `ref` + `version` trả bản đã có. Quy trình kiểm mọi luật công bố: sai thì ném `PROCEDURE_REJECTED` kèm lý do.
   */
  createManagedDefinition?(tenantId: string, request: ManagedDefinitionRequest): Promise<{ id: string; code: string; name: string }>;
  /** Các bước của hồ sơ để vẽ tiến trình duyệt; `undefined` khi hồ sơ không còn. */
  stepOverview?(tenantId: string, instanceId: string): Promise<ProcedureStepOverview | undefined>;
}

/** Chủ thể đang được chờ ở bước hiện tại: `user`, `position`, `organization_unit`... */
export interface ProcedureStepAssignee {
  readonly subjectType: string;
  readonly subjectId: string;
  readonly label: string | null;
}

export interface ProcedureCurrentStep {
  readonly instanceId: string;
  readonly status: string;
  readonly currentStepName?: string | null;
  /** Nhãn đã cấu hình, nối bằng dấu phẩy; có thể là tên chức danh. */
  readonly currentAssigneeName?: string | null;
  /** Vắng khi Quy trình là bản cũ chưa trả trường này. */
  readonly currentAssignees?: readonly ProcedureStepAssignee[];
}

/**
 * Hồ sơ người dùng đang được Quy trình giao xử lý (`POST /v1/internal/instances/actionable`, tối đa 100 mã mỗi lần).
 * Quy trình là nơi duy nhất quyết định người duyệt từng bước.
 */
export interface ProcedureActionableReader {
  actionableInstanceIds(tenantId: string, actorUserId: string, instanceIds: readonly string[]): Promise<string[]>;
  /**
   * Bước đang xử lý và người xử lý của các hồ sơ (`POST /v1/internal/instances/status`, tối đa 100 mã), để hiện "đang
   * chờ ai" ở việc đang chờ duyệt. Không có (client giả cũ) thì không hiện.
   */
  instanceStatuses?(
    tenantId: string,
    ids: readonly string[],
  ): Promise<readonly ProcedureCurrentStep[]>;
}

/** Tạo phiên Quy trình cho liên kết vừa ghi (sau commit); lỗi được ghi vào liên kết để worker thử lại. */
export interface ApprovalLinks {
  start(tenantId: string, linkId: string): Promise<void>;
  /**
   * Huỷ hồ sơ Quy trình khi xoá báo giá: `cancelled` đã huỷ hoặc Quy trình không còn hồ sơ; `finished` hồ sơ đã kết
   * thúc (đã duyệt, từ chối) nên không xoá báo giá. Không hỗ trợ (client giả cũ) thì `unsupported`.
   */
  cancel?(
    tenantId: string,
    instanceId: string,
    input: { readonly reason: string; readonly actorUserId?: string; readonly actorName?: string },
  ): Promise<'cancelled' | 'finished' | 'unsupported'>;
}
