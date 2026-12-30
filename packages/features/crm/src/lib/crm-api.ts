import {
  CRM_LIST_PAGE_SIZE,
  CRM_API_ROOT,
  type QuoteExcelSettings,
  type Activity,
  type ActivityListQuery,
  type ChangeOpportunityStageRequest,
  type ConvertLeadRequest,
  type ConvertLeadResult,
  type CreateActivityRequest,
  type CreateCustomerRequest,
  type CreateLeadRequest,
  type CreateOpportunityRequest,
  type CrmPage,
  type CrmPerson,
  type CrmSettings,
  type CrmStatus,
  type CustomerDetail,
  type CustomerGroup,
  type CustomerKindOption,
  type CustomerListQuery,
  type CustomerSummary,
  type CustomerTimelineEntry,
  type Lead,
  type LeadListQuery,
  type OpportunityBoard,
  type OpportunityByCustomerPage,
  type OpportunityByCustomerQuery,
  type OpportunityDetail,
  type MyStageTask,
  type OpportunityListQuery,
  type OpportunityStagePlan,
  type OpportunitySummary,
  type Pipeline,
  type StageRequirementCheck,
  type SaveContactRequest,
  type SaveCustomerGroupRequest,
  type SaveCustomerKindRequest,
  type SaveCustomerProfileRequest,
  type TaxCodeMatch,
  type UpdateActivityRequest,
  type UpdateCustomerRequest,
  type UpdateLeadRequest,
  type SkipStageRequest,
  type CreateTenderProfileRequest,
  type RecordTenderResultRequest,
  type SaveTenderPartnerRequest,
  type TenderDecisionRequest,
  type TenderProfile,
  type TenderVersionRequest,
  type UpdateTenderProfileRequest,
  type UpdateOpportunityRequest,
  type UpdateStageAssigneeRequest,
} from '@enterprise-platform/contracts-crm';
import type { ProcedureDecisionOptions, ProcedureDecisionRequest, ProcedureDecisionResult } from '@enterprise-platform/contracts-procedure-engine';
import { asTenderProfile } from './tender/tender.model';
import type {
  BulkPriceListItemsRequest,
  DiscountPolicy,
  PriceListDetail,
  PriceListSummary,
  PriceListSyncResult,
  PriceListSyncStatus,
  PricingResult,
  PricingSettings,
  QuotePreviewRequest,
  SaveDiscountPolicyRequest,
  SavePriceListItemRequest,
  SavePriceListRequest,
} from '@enterprise-platform/contracts-crm';
import type {
  ApprovalFlow,
  ApprovalFlowKind,
  ApprovalFlowOptions,
  ApprovalFlowStatus,
  ApprovalFlowSummary,
  ApprovalProgress,
  ApprovalWaiting,
  SaveApprovalFlowRequest,
  ApprovalBinding,
  ApprovalKind,
  CreateQuoteRequest,
  CrmCatalogPage,
  QuoteLinePickerSettings,
  QuotePriceHistory,
  QuotePriceHistorySettings,
  QuoteExternalInboundItem,
  ProcedureDefinitionOption,
  QuoteApprovalSettings,
  QuoteComparison,
  QuoteDecisionRequest,
  QuoteDetail,
  QuoteListQuery,
  QuoteChangesRequest,
  QuoteReviewEntry,
  QuoteNoteRequest,
  QuoteSummary,
  SaveApprovalBindingRequest,
  AddQuoteLinesRequest,
  SaveQuoteLineRequest,
  UpdateQuoteVersionRequest,
} from '@enterprise-platform/contracts-crm';
import type {
  ContractActionRequest,
  ContractDetail,
  ContractListQuery,
  ContractQuotePreview,
  ContractSummary,
  ConvertQuoteResult,
  CreateSalesOrderRequest,
  CrmMaterialStock,
  CrmWarehouseOption,
  RequestIssueAllRequest,
  RequestIssueAllResult,
  CancelSalesOrderRequest,
  SalesOrderActionRequest,
  SalesOrderDetail,
  SalesOrderListQuery,
  SalesOrderSummary,
  SalesSettings,
  SaveContractRequest,
  SaveDeliveryPlanRequest,
  SaveOrderInfoNoteRequest,
  SavePaymentTermsRequest,
  UpdateSalesOrderRequest,
} from '@enterprise-platform/contracts-crm';
import type {
  CreateWarrantyCaseRequest,
  InspectWarrantyLineRequest,
  ResolveWarrantyLineRequest,
  WarrantyActionRequest,
  WarrantyCaseDetail,
  WarrantyCaseListQuery,
  WarrantyCaseSummary,
  WarrantyDeviceDocument,
  WarrantyLookupItem,
  WarrantyLookupQuery,
  WarrantySerialHistory,
  WarrantySettings,
} from '@enterprise-platform/contracts-crm';
import type {
  AdjustmentActionRequest,
  AdjustmentListQuery,
  CreateAdjustmentRequest,
  CreateReceiptRequest,
  CreditDecisionRequest,
  CustomerAgingRow,
  CustomerLedger,
  ReceiptActionRequest,
  ReceiptDetail,
  ReceiptListQuery,
  ReceiptSummary,
  ReceivableAdjustment,
  ReceivableAgingQuery,
  ReceivableSettings,
  ResendReceiptRequest,
} from '@enterprise-platform/contracts-crm';
import type {
  CompleteDocumentUploadRequest,
  CreateDocumentFolderRequest,
  CreateDocumentRequest,
  CreateDocumentResponse,
  CreateDocumentVersionRequest,
  CrmDocument,
  CrmDocumentAudience,
  CrmDocumentDetail,
  CrmDocumentFolder,
  CrmDocumentType,
  CrmDocumentVersion,
  DocumentDownloadTicket,
  DocumentListQuery,
  DocumentUploadTicket,
  UpdateDocumentRequest,
} from '@enterprise-platform/contracts-crm';
import type {
  ConversionReport,
  ConversionReportQuery,
  ReceivableReport,
  ReceivableReportQuery,
  SalesAlertList,
  SalesAlertQuery,
  SalesReport,
  SalesReportQuery,
} from '@enterprise-platform/contracts-crm';
import type { DashboardQuery, SalesDashboard } from '@enterprise-platform/contracts-crm';
import type {
  BusinessPlanDecisionRequest,
  BusinessPlanDetail,
  BusinessPlanDeviationSettings,
  BusinessPlanProcessSettings,
  BusinessPlanReopenRequest,
  SaveBusinessPlanRequest,
} from '@enterprise-platform/contracts-crm';
import type { CreateDocumentTypeRequest, UpdateDocumentTypeRequest } from '@enterprise-platform/contracts-crm';
import type { CompleteContractStepRequest, ContractProcessSettings, ReopenContractStepRequest } from '@enterprise-platform/contracts-crm';
import type {
  AddOpportunityPromotionRequest,
  AddQuoteDocumentReferenceRequest,
  OpportunityPromotion,
  PromotionCatalogItem,
  PromotionKind,
  QuoteDocumentCandidate,
  QuoteDocumentCandidateQuery,
  QuoteDocumentReference,
  SavePromotionCatalogRequest,
  SaveQuotePromotionsRequest,
  SaveQuotePromotionsResponse,
  QuoteVolumeFiles,
  SaveQuoteVolumePartRequest,
  SetQuoteVolumeIgnoredRequest,
} from '@enterprise-platform/contracts-crm';
import { authFetch } from '@enterprise-platform/shared-ui';

/** Lỗi API: thân lỗi đã có `code` và `message` tiếng Việt; có thể kèm dữ liệu thêm như `matches`. */
export interface CrmApiError {
  readonly statusCode?: number;
  readonly code?: string;
  readonly message?: string;
  readonly matches?: readonly TaxCodeMatch[];
  /** Điều kiện chuyển giai đoạn còn thiếu (STAGE_REQUIREMENTS_NOT_MET, ACCEPTED_QUOTE_REQUIRED). */
  readonly missing?: readonly { kind: string; ref: string; message: string }[];
  /** Lỗi từng trường khi lưu bố cục mẫu báo giá (`LAYOUT_*`). */
  readonly errors?: readonly QuoteLayoutError[];
  /** Lỗi từng trường khi lưu tổ chức báo giá hoặc thông tin tổ chức trên báo giá (`SALES_ORGANIZATION_INVALID`). */
  readonly fieldErrors?: readonly SalesOrganizationError[];
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  // `authFetch` tự gắn cookie phiên, `x-csrf-token` và làm mới phiên một lần khi gặp 401.
  const response = await authFetch(`${CRM_API_ROOT}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
  });
  if (response.status === 401) {
    window.location.assign('/');
    throw { code: 'UNAUTHENTICATED', message: 'Phiên đăng nhập đã hết.' } satisfies CrmApiError;
  }
  if (response.status === 204) return undefined as T;
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw { statusCode: response.status, ...body } as CrmApiError;
  return body as T;
}

const send = <T>(method: string, path: string, body?: unknown) =>
  request<T>(path, { method, body: body === undefined ? undefined : JSON.stringify(body) });

/** Chuỗi truy vấn từ bộ lọc, bỏ giá trị rỗng. */
export function toQuery(params: object): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue;
    query.set(key, String(value));
  }
  const text = query.toString();
  return text ? `?${text}` : '';
}

/** Lời nhắn lỗi để hiện thẳng cho người dùng. */
export function errorMessage(cause: unknown, fallback: string): string {
  const message = (cause as CrmApiError | undefined)?.message;
  return typeof message === 'string' && message ? message : fallback;
}

export const loadCrmStatus = () => request<CrmStatus>('/status', { cache: 'no-store' });

// Khách hàng
export const listCustomers = (query: CustomerListQuery) =>
  request<CrmPage<CustomerSummary>>(`/customers${toQuery(query)}`, { cache: 'no-store' });
export const getCustomer = (id: string) => request<CustomerDetail>(`/customers/${encodeURIComponent(id)}`);
export const findTaxCodeMatches = (taxCode: string, excludeId?: string) =>
  request<TaxCodeMatch[]>(`/customers/tax-code-matches${toQuery({ taxCode, excludeId })}`);
export const createCustomer = (body: CreateCustomerRequest) => send<CustomerDetail>('POST', '/customers', body);
export const updateCustomer = (id: string, body: UpdateCustomerRequest) =>
  send<CustomerDetail>('PATCH', `/customers/${encodeURIComponent(id)}`, body);
export const saveCustomerProfile = (id: string, body: SaveCustomerProfileRequest) =>
  send<CustomerDetail>('PUT', `/customers/${encodeURIComponent(id)}/profile`, body);
export const addContact = (customerId: string, body: SaveContactRequest) =>
  send<CustomerDetail>('POST', `/customers/${encodeURIComponent(customerId)}/contacts`, body);
export const updateContact = (customerId: string, contactId: string, body: SaveContactRequest) =>
  send<CustomerDetail>('PATCH', `/customers/${encodeURIComponent(customerId)}/contacts/${encodeURIComponent(contactId)}`, body);
export const setPrimaryContact = (customerId: string, contactId: string) =>
  send<CustomerDetail>('POST', `/customers/${encodeURIComponent(customerId)}/contacts/${encodeURIComponent(contactId)}/primary`);
export const deleteContact = (customerId: string, contactId: string) =>
  send<CustomerDetail>('DELETE', `/customers/${encodeURIComponent(customerId)}/contacts/${encodeURIComponent(contactId)}`);
export const loadTimeline = (customerId: string, cursor?: string) =>
  request<CrmPage<CustomerTimelineEntry>>(
    `/customers/${encodeURIComponent(customerId)}/timeline${toQuery({ cursor, limit: CRM_LIST_PAGE_SIZE })}`,
    { cache: 'no-store' },
  );

// Nhóm khách, cấu hình, danh bạ
export const listGroups = () => request<CustomerGroup[]>('/customer-groups', { cache: 'no-store' });
export const createGroup = (body: SaveCustomerGroupRequest) => send<CustomerGroup>('POST', '/customer-groups', body);
export const updateGroup = (id: string, body: SaveCustomerGroupRequest) =>
  send<CustomerGroup>('PATCH', `/customer-groups/${encodeURIComponent(id)}`, body);
export const deleteGroup = (id: string) => send<void>('DELETE', `/customer-groups/${encodeURIComponent(id)}`);
export const listKinds = () => request<CustomerKindOption[]>('/customer-kinds', { cache: 'no-store' });
export const createKind = (body: SaveCustomerKindRequest) => send<CustomerKindOption>('POST', '/customer-kinds', body);
export const updateKind = (code: string, body: SaveCustomerKindRequest) =>
  send<CustomerKindOption>('PATCH', `/customer-kinds/${encodeURIComponent(code)}`, body);
export const deleteKind = (code: string) => send<void>('DELETE', `/customer-kinds/${encodeURIComponent(code)}`);
export const loadSettings = () => request<CrmSettings>('/settings', { cache: 'no-store' });
export const saveSettings = (body: Partial<CrmSettings>) => send<CrmSettings>('PUT', '/settings', body);
/** Kèm người đã nghỉ (`inactive: true`) để tra tên; `personOptions`/`peopleOptions` loại họ khỏi ô chọn. */
export const listPeople = () => request<CrmPerson[]>('/people?include_former=1');

// Lead
export const listLeads = (query: LeadListQuery) => request<CrmPage<Lead>>(`/leads${toQuery(query)}`, { cache: 'no-store' });
export const createLead = (body: CreateLeadRequest) => send<Lead>('POST', '/leads', body);
export const updateLead = (id: string, body: UpdateLeadRequest) => send<Lead>('PATCH', `/leads/${encodeURIComponent(id)}`, body);
export const convertLead = (id: string, body: ConvertLeadRequest) =>
  send<ConvertLeadResult>('POST', `/leads/${encodeURIComponent(id)}/convert`, body);

// Cơ hội
export const listOpportunities = (query: OpportunityListQuery) =>
  request<CrmPage<OpportunitySummary>>(`/opportunities${toQuery(query)}`, { cache: 'no-store' });
export const listOpportunitiesByCustomer = (query: OpportunityByCustomerQuery) =>
  request<OpportunityByCustomerPage>(`/opportunities/by-customer${toQuery(query)}`, { cache: 'no-store' });
export const loadBoard = (query: { ownerUserId?: string; q?: string; pipelineId?: string; includeBranch?: boolean }) =>
  request<OpportunityBoard>(`/opportunities/board${toQuery(query)}`, { cache: 'no-store' });
export const listPipelines = () => request<readonly Pipeline[]>('/opportunities/pipelines');
/** Bật hoặc tắt gợi ý chăm sóc lại khi Thua của một luồng (chỉ `crm.manage`); trả lại các luồng. */
export const setPipelineCareSuggestion = (pipelineId: string, careSuggestion: boolean) =>
  send<readonly Pipeline[]>('PUT', `/opportunities/pipelines/${encodeURIComponent(pipelineId)}/care-suggestion`, { careSuggestion });
export const getStageRequirements = (id: string, stage: string) =>
  request<readonly StageRequirementCheck[]>(
    `/opportunities/${encodeURIComponent(id)}/stage-requirements${toQuery({ stage })}`,
    { cache: 'no-store' },
  );
export const getOpportunity = (id: string) => request<OpportunityDetail>(`/opportunities/${encodeURIComponent(id)}`);
export const createOpportunity = (body: CreateOpportunityRequest) =>
  send<OpportunityDetail>('POST', '/opportunities', body);
export const updateOpportunity = (id: string, body: UpdateOpportunityRequest) =>
  send<OpportunityDetail>('PATCH', `/opportunities/${encodeURIComponent(id)}`, body);
export const changeOpportunityStage = (id: string, body: ChangeOpportunityStageRequest) =>
  send<OpportunityDetail>('PATCH', `/opportunities/${encodeURIComponent(id)}/stage`, body);
export const getStagePlan = (id: string) =>
  request<OpportunityStagePlan>(`/opportunities/${encodeURIComponent(id)}/stage-plan`, { cache: 'no-store' });
export const updateStageAssignee = (id: string, stageId: string, body: UpdateStageAssigneeRequest) =>
  send<OpportunityStagePlan>(
    'PATCH',
    `/opportunities/${encodeURIComponent(id)}/stage-plan/${encodeURIComponent(stageId)}/assignee`,
    body,
  );
export const skipStage = (id: string, stageId: string, body: SkipStageRequest) =>
  send<OpportunityStagePlan>(
    'POST',
    `/opportunities/${encodeURIComponent(id)}/stage-plan/${encodeURIComponent(stageId)}/skip`,
    body,
  );
export const listMyStageTasks = () =>
  request<readonly MyStageTask[]>('/opportunities/my-stage-tasks', { cache: 'no-store' });

// Hồ sơ thầu (luồng Chào thầu)
const tenderPath = (id: string) => `/opportunities/${encodeURIComponent(id)}/tender`;
export const getTender = async (id: string): Promise<TenderProfile | null> =>
  asTenderProfile(await request<TenderProfile | null>(tenderPath(id), { cache: 'no-store' }));
export const createTender = (id: string, body: CreateTenderProfileRequest) => send<TenderProfile>('POST', tenderPath(id), body);
export const updateTender = (id: string, body: UpdateTenderProfileRequest) => send<TenderProfile>('PUT', tenderPath(id), body);
export const addTenderPartner = (id: string, body: SaveTenderPartnerRequest) =>
  send<TenderProfile>('POST', `${tenderPath(id)}/partners`, body);
export const updateTenderPartner = (id: string, partnerId: string, body: SaveTenderPartnerRequest) =>
  send<TenderProfile>('PUT', `${tenderPath(id)}/partners/${encodeURIComponent(partnerId)}`, body);
export const deleteTenderPartner = (id: string, partnerId: string) =>
  send<TenderProfile>('DELETE', `${tenderPath(id)}/partners/${encodeURIComponent(partnerId)}`);
export type TenderPlanAction = 'submit' | 'approve' | 'reject';
export const tenderPlanAction = (id: string, action: TenderPlanAction, body: TenderVersionRequest | TenderDecisionRequest) =>
  send<TenderProfile>('POST', `${tenderPath(id)}/plan/${action}`, body);
export const recordTenderResult = (id: string, body: RecordTenderResultRequest) =>
  send<TenderProfile>('POST', `${tenderPath(id)}/result`, body);

// Hoạt động
export const listActivities = (query: ActivityListQuery) =>
  request<CrmPage<Activity>>(`/activities${toQuery(query)}`, { cache: 'no-store' });
export const getActivity = (id: string) => request<Activity>(`/activities/${encodeURIComponent(id)}`);
export const createActivity = (body: CreateActivityRequest) => send<Activity>('POST', '/activities', body);
export const updateActivity = (id: string, body: UpdateActivityRequest) =>
  send<Activity>('PATCH', `/activities/${encodeURIComponent(id)}`, body);

// Bảng giá, chính sách chiết khấu, thử tính giá
export const listPriceLists = () => request<PriceListSummary[]>('/price-lists', { cache: 'no-store' });
export const getPriceList = (id: string) =>
  request<PriceListDetail>(`/price-lists/${encodeURIComponent(id)}`, { cache: 'no-store' });
export const createPriceList = (body: SavePriceListRequest) => send<PriceListDetail>('POST', '/price-lists', body);
export const updatePriceList = (id: string, body: SavePriceListRequest) =>
  send<PriceListDetail>('PATCH', `/price-lists/${encodeURIComponent(id)}`, body);
export const deletePriceList = (id: string) => send<void>('DELETE', `/price-lists/${encodeURIComponent(id)}`);
export const addPriceListItem = (id: string, body: SavePriceListItemRequest) =>
  send<PriceListDetail>('POST', `/price-lists/${encodeURIComponent(id)}/items`, body);
export const upsertPriceListItems = (id: string, body: BulkPriceListItemsRequest) =>
  send<PriceListDetail>('POST', `/price-lists/${encodeURIComponent(id)}/items/bulk`, body);
export const updatePriceListItem = (id: string, itemId: string, body: SavePriceListItemRequest) =>
  send<PriceListDetail>('PATCH', `/price-lists/${encodeURIComponent(id)}/items/${encodeURIComponent(itemId)}`, body);
export const deletePriceListItem = (id: string, itemId: string) =>
  send<PriceListDetail>('DELETE', `/price-lists/${encodeURIComponent(id)}/items/${encodeURIComponent(itemId)}`);
/** Bảng theo tỷ lệ: nhập giá tay một dòng (`SetManualPriceRequest`). */
export const setManualPrice = (id: string, itemId: string, price: number) =>
  send<PriceListDetail>('PUT', `/price-lists/${encodeURIComponent(id)}/items/${encodeURIComponent(itemId)}/manual-price`, { price });
/** Bảng theo tỷ lệ: bỏ giá tay, dòng về giá theo tỷ lệ. */
export const clearManualPrice = (id: string, itemId: string) =>
  send<PriceListDetail>('DELETE', `/price-lists/${encodeURIComponent(id)}/items/${encodeURIComponent(itemId)}/manual-price`);
/** Bảng theo tỷ lệ: nhập thuế suất tay một dòng (`SetVatRateRequest`), giữ khi đồng bộ. */
export const setPriceListVatRate = (id: string, itemId: string, vatRate: number) =>
  send<PriceListDetail>('PUT', `/price-lists/${encodeURIComponent(id)}/items/${encodeURIComponent(itemId)}/vat-rate`, { vatRate });
/** Bảng theo tỷ lệ: bỏ thuế suất tay, dòng về thuế suất của bảng mặc định. */
export const clearPriceListVatRate = (id: string, itemId: string) =>
  send<PriceListDetail>('DELETE', `/price-lists/${encodeURIComponent(id)}/items/${encodeURIComponent(itemId)}/vat-rate`);
/** Trạng thái đồng bộ bảng giá mặc định với Kho (chỉ quản trị CRM; người khác nhận 403). */
export const loadCatalogSyncStatus = () => request<PriceListSyncStatus>('/pricing/catalog-sync', { cache: 'no-store' });
export const syncCatalog = () => send<PriceListSyncResult>('POST', '/pricing/catalog-sync');
export const listDiscountPolicies = () => request<DiscountPolicy[]>('/discount-policies', { cache: 'no-store' });
export const createDiscountPolicy = (body: SaveDiscountPolicyRequest) =>
  send<DiscountPolicy>('POST', '/discount-policies', body);
export const updateDiscountPolicy = (id: string, body: SaveDiscountPolicyRequest) =>
  send<DiscountPolicy>('PATCH', `/discount-policies/${encodeURIComponent(id)}`, body);
export const deleteDiscountPolicy = (id: string) => send<void>('DELETE', `/discount-policies/${encodeURIComponent(id)}`);
export const loadPricingSettings = () => request<PricingSettings>('/pricing/settings', { cache: 'no-store' });
export const savePricingSettings = (body: PricingSettings) => send<PricingSettings>('PUT', '/pricing/settings', body);
export const previewQuote = (body: QuotePreviewRequest) => send<PricingResult>('POST', '/pricing/quote-preview', body);

// Báo giá
const quotePath = (id: string, versionNo?: number) =>
  `/quotes/${encodeURIComponent(id)}${versionNo === undefined ? '' : `/versions/${versionNo}`}`;
/** Việc cần xử lý của người xem (plan mục 17.4): chờ tôi duyệt và việc của báo giá tôi phụ trách. */
export const getMyTasks = () => request<CrmTaskList>('/my-tasks', { cache: 'no-store' });
export const listQuotes = (query: QuoteListQuery) =>
  request<CrmPage<QuoteSummary>>(`/quotes${toQuery(query)}`, { cache: 'no-store' });
export const getQuote = (id: string, versionNo?: number) =>
  request<QuoteDetail>(`${quotePath(id)}${toQuery({ version: versionNo })}`, { cache: 'no-store' });
export const createQuote = (body: CreateQuoteRequest) => send<QuoteDetail>('POST', '/quotes', body);
export const quoteReviews = (id: string) => request<QuoteReviewEntry[]>(`${quotePath(id)}/reviews`, { cache: 'no-store' });
export const postQuoteReview = (id: string, no: number, data: QuoteNoteRequest) =>
  send<QuoteReviewEntry[]>('POST', `${quotePath(id, no)}/reviews`, data);
export const applyQuoteChanges = (id: string, no: number, data: QuoteChangesRequest) =>
  send<QuoteDetail>('POST', `${quotePath(id, no)}/changes`, data);
export const updateQuoteVersion = (id: string, versionNo: number, body: UpdateQuoteVersionRequest) =>
  send<QuoteDetail>('PATCH', quotePath(id, versionNo), body);
export const addQuoteLine = (id: string, versionNo: number, body: SaveQuoteLineRequest) =>
  send<QuoteDetail>('POST', `${quotePath(id, versionNo)}/lines`, body);
/** Thêm nhiều dòng một lần (tất cả hoặc không); lỗi 400 `LINES_INVALID` kèm `errors` theo dòng. */
export const addQuoteLines = (id: string, versionNo: number, body: AddQuoteLinesRequest) =>
  send<QuoteDetail>('POST', `${quotePath(id, versionNo)}/lines/batch`, body);
export const updateQuoteLine = (id: string, versionNo: number, lineId: string, body: SaveQuoteLineRequest) =>
  send<QuoteDetail>('PATCH', `${quotePath(id, versionNo)}/lines/${encodeURIComponent(lineId)}`, body);
/** Xoá hẳn báo giá Nháp hoặc Chờ duyệt có một phiên bản; đang duyệt qua Quy trình thì máy chủ huỷ hồ sơ bên đó. */
export const deleteQuote = (id: string) => send<void>('DELETE', `/quotes/${encodeURIComponent(id)}`);
export const removeQuoteLine = (id: string, versionNo: number, lineId: string, revision: number) =>
  send<QuoteDetail>('DELETE', `${quotePath(id, versionNo)}/lines/${encodeURIComponent(lineId)}${toQuery({ revision })}`);
/** `recalculate`, `revise`, `submit`, `approve`, `reject`, `send`, `accept`, `decline`, `reopen`. */
export type QuoteAction = 'recalculate' | 'revise' | 'submit' | 'approve' | 'reject' | 'send' | 'accept' | 'decline' | 'reopen';
export const quoteAction = (id: string, versionNo: number, action: QuoteAction, body: QuoteDecisionRequest) =>
  send<QuoteDetail>('POST', `${quotePath(id, versionNo)}/${action}`, body);
/** Hồ sơ Quy trình của báo giá: người xem duyệt / từ chối được gì ngay tại đây, và gửi quyết định. */
export const getProcedureDecisionOptions = (instanceId: string) =>
  request<ProcedureDecisionOptions>(`/procedure-approvals/${encodeURIComponent(instanceId)}/options`, { cache: 'no-store' });
export const decideProcedure = (
  instanceId: string,
  body: Pick<ProcedureDecisionRequest, 'action' | 'comment' | 'expectedStepId' | 'expectedRoleStage' | 'idempotencyKey'>,
) => send<ProcedureDecisionResult>('POST', `/procedure-approvals/${encodeURIComponent(instanceId)}/decision`, body);
export const compareQuote = (id: string, from: number, to: number) =>
  request<QuoteComparison>(`${quotePath(id)}/compare${toQuery({ from, to })}`, { cache: 'no-store' });
export interface CatalogSearchQuery {
  readonly search: string;
  /** `nextCursor` của trang trước; rỗng là trang đầu. */
  readonly cursor?: string | null;
  /** Lọc nhóm: STOCK (hàng hoá), SERVICE (dịch vụ); rỗng là cả hai. */
  readonly kind?: string;
  /** Lọc đúng phân loại; rỗng là mọi phân loại. */
  readonly tradeCategory?: string;
  /** Chỉ mặt hàng có giá bán cho phiên bản báo giá này (bảng giá của khách, bảng chuẩn, hợp đồng). */
  readonly pricedFor?: { readonly quoteId: string; readonly versionNo: number };
}
/** Số mặt hàng mỗi trang của hộp chọn mặt hàng. */
export const CATALOG_PAGE_SIZE = 20;
/** Tìm mặt hàng theo trang, xếp theo mã. */
export const searchCatalog = ({ search, cursor, kind, tradeCategory, pricedFor }: CatalogSearchQuery) =>
  request<CrmCatalogPage>(
    `/catalog/materials${toQuery({ search, limit: CATALOG_PAGE_SIZE, cursor, kind, tradeCategory, ...(pricedFor ?? {}) })}`,
    { cache: 'no-store' },
  );
/** Phân loại đang dùng trên mặt hàng ở Kho (ô lọc Phân loại); `kind` thu hẹp theo nhóm. */
export const listCatalogTradeCategories = (kind?: string) =>
  request<string[]>(`/catalog/trade-categories${toQuery({ kind })}`, { cache: 'no-store' });
export const loadQuoteLinePickerSettings = () => request<QuoteLinePickerSettings>('/quote-line-picker-settings', { cache: 'no-store' });
/** Phiếu lập bên Testinghub chưa thành báo giá (chờ, lỗi). */
export const loadTestinghubInbound = () => request<QuoteExternalInboundItem[]>('/quotes/testinghub-inbound', { cache: 'no-store' });
/** Tệp đính kèm báo giá và phần khối lượng Trợ lý đã đọc. */
export const loadQuoteVolumeFiles = (quoteId: string) =>
  request<QuoteVolumeFiles>(`/quotes/${encodeURIComponent(quoteId)}/volume-files`, { cache: 'no-store' });
export const saveQuoteVolumePart = (quoteId: string, documentId: string, body: SaveQuoteVolumePartRequest) =>
  send<QuoteVolumeFiles>('POST', `/quotes/${encodeURIComponent(quoteId)}/volume-files/${encodeURIComponent(documentId)}/parts`, body);
export const setQuoteVolumeIgnored = (quoteId: string, documentId: string, body: SetQuoteVolumeIgnoredRequest) =>
  send<QuoteVolumeFiles>('PUT', `/quotes/${encodeURIComponent(quoteId)}/volume-files/${encodeURIComponent(documentId)}/ignored`, body);
export const saveQuoteLinePickerSettings = (body: QuoteLinePickerSettings) =>
  send<QuoteLinePickerSettings>('PUT', '/quote-line-picker-settings', body);
/** Giá gần đây của một mặt hàng cho phiên bản Nháp đang lập. */
export const loadQuotePriceHistory = (id: string, versionNo: number, materialId: string) =>
  request<QuotePriceHistory>(`${quotePath(id, versionNo)}/price-history${toQuery({ materialId })}`, { cache: 'no-store' });
export const loadQuotePriceHistorySettings = () => request<QuotePriceHistorySettings>('/quote-price-history-settings', { cache: 'no-store' });
export const saveQuotePriceHistorySettings = (body: QuotePriceHistorySettings) =>
  send<QuotePriceHistorySettings>('PUT', '/quote-price-history-settings', body);

// Cách duyệt, ngưỡng duyệt
export const listApprovalBindings = () => request<ApprovalBinding[]>('/approval-bindings', { cache: 'no-store' });
export const saveApprovalBinding = (kind: ApprovalKind, body: SaveApprovalBindingRequest) =>
  send<ApprovalBinding[]>('PUT', `/approval-bindings/${kind}`, body);
export const listProcedureOptions = () =>
  request<ProcedureDefinitionOption[]>('/approval-bindings/procedures', { cache: 'no-store' });

// Quy trình duyệt của Kinh doanh (luồng duyệt cấu hình trong Cấu hình)
export const listApprovalFlows = (kind?: ApprovalFlowKind) =>
  request<ApprovalFlowSummary[]>(`/approval-flows${toQuery({ kind })}`, { cache: 'no-store' });
export const loadApprovalFlow = (id: string) => request<ApprovalFlow>(`/approval-flows/${encodeURIComponent(id)}`, { cache: 'no-store' });
export const loadApprovalFlowOptions = () => request<ApprovalFlowOptions>('/approval-flows/options', { cache: 'no-store' });
export const createApprovalFlow = (body: SaveApprovalFlowRequest) => send<ApprovalFlow>('POST', '/approval-flows', body);
export const createApprovalFlowFromPolicy = (kind: ApprovalFlowKind) => send<ApprovalFlow>('POST', '/approval-flows/from-policy', { kind });
export const saveApprovalFlow = (id: string, body: SaveApprovalFlowRequest) =>
  send<ApprovalFlow>('PUT', `/approval-flows/${encodeURIComponent(id)}`, body);
export const setApprovalFlowStatus = (id: string, status: ApprovalFlowStatus) =>
  send<ApprovalFlow>('PUT', `/approval-flows/${encodeURIComponent(id)}/status`, { status });
export const cloneApprovalFlow = (id: string) => send<ApprovalFlow>('POST', `/approval-flows/${encodeURIComponent(id)}/clone`);
export const deleteApprovalFlow = (id: string) => send<void>('DELETE', `/approval-flows/${encodeURIComponent(id)}`);
/** Tiến trình duyệt của một phiên bản báo giá theo luồng duyệt; rỗng khi không duyệt theo luồng hoặc luồng ẩn sơ đồ. */
export const loadQuoteApprovalProgress = (quoteId: string, versionNo?: number) =>
  request<{ progress: ApprovalProgress | null }>(`/quotes/${encodeURIComponent(quoteId)}/approval-progress${toQuery({ versionNo })}`, {
    cache: 'no-store',
  }).then((result) => result.progress ?? null);
/** Đang chờ ai duyệt; rỗng khi không chờ duyệt hoặc máy chủ không xác định được người. */
export const loadQuoteApprovalWaiting = (quoteId: string, versionNo?: number) =>
  request<{ waiting: ApprovalWaiting | null }>(`/quotes/${encodeURIComponent(quoteId)}/approval-waiting${toQuery({ versionNo })}`, {
    cache: 'no-store',
  }).then((result) => result.waiting ?? null);
export const loadObjectApprovalWaiting = (kind: 'CONTRACT' | 'ORDER', id: string) =>
  request<{ waiting: ApprovalWaiting | null }>(`/${kind === 'CONTRACT' ? 'contracts' : 'orders'}/${encodeURIComponent(id)}/approval-waiting`, {
    cache: 'no-store',
  }).then((result) => result.waiting ?? null);
/** Trình duyệt, thu hồi và tiến trình duyệt của hợp đồng bán, đơn bán (Quy trình duyệt của Kinh doanh). */
export const submitObjectApproval = (kind: 'CONTRACT' | 'ORDER', id: string) =>
  send<ContractDetail | SalesOrderDetail>('POST', `/${kind === 'CONTRACT' ? 'contracts' : 'orders'}/${encodeURIComponent(id)}/submit-approval`);
export const withdrawObjectApproval = (kind: 'CONTRACT' | 'ORDER', id: string) =>
  send<ContractDetail | SalesOrderDetail>('POST', `/${kind === 'CONTRACT' ? 'contracts' : 'orders'}/${encodeURIComponent(id)}/withdraw-approval`);
export const loadObjectApprovalProgress = (kind: 'CONTRACT' | 'ORDER', id: string) =>
  request<{ progress: ApprovalProgress | null }>(`/${kind === 'CONTRACT' ? 'contracts' : 'orders'}/${encodeURIComponent(id)}/approval-progress`, {
    cache: 'no-store',
  }).then((result) => result.progress ?? null);
export const loadQuoteApprovalSettings = () =>
  request<QuoteApprovalSettings>('/quote-approval/settings', { cache: 'no-store' });
export const saveQuoteApprovalSettings = (body: QuoteApprovalSettings) =>
  send<QuoteApprovalSettings>('PUT', '/quote-approval/settings', body);

// Phương án kinh doanh (PAKD) của phiên bản báo giá
const planPath = (id: string, versionNo: number) => `${quotePath(id, versionNo)}/business-plan`;
export const getBusinessPlan = (id: string, versionNo: number) =>
  request<BusinessPlanDetail | null>(planPath(id, versionNo), { cache: 'no-store' });
export const saveBusinessPlan = (id: string, versionNo: number, body: SaveBusinessPlanRequest) =>
  send<BusinessPlanDetail>('PUT', planPath(id, versionNo), body);
export type BusinessPlanAction = 'submit' | 'approve' | 'reject';
export const businessPlanAction = (id: string, versionNo: number, action: BusinessPlanAction, body: BusinessPlanDecisionRequest) =>
  send<BusinessPlanDetail>('POST', `${planPath(id, versionNo)}/${action}`, body);
export const reopenBusinessPlan = (id: string, versionNo: number, body: BusinessPlanReopenRequest) =>
  send<BusinessPlanDetail>('POST', `${planPath(id, versionNo)}/reopen`, body);
export const loadBusinessPlanApprovalWaiting = (id: string, versionNo: number) =>
  request<{ waiting: ApprovalWaiting | null }>(`${planPath(id, versionNo)}/approval-waiting`, { cache: 'no-store' }).then((value) => value.waiting ?? null);
export const loadBusinessPlanApprovalProgress = (id: string, versionNo: number) =>
  request<{ progress: ApprovalProgress | null }>(`${planPath(id, versionNo)}/approval-progress`, { cache: 'no-store' }).then((value) => value.progress ?? null);
/** Quy định của công ty về phương án kinh doanh (Cấu hình → Quy trình bán hàng). */
export const loadBusinessPlanProcess = () => request<BusinessPlanProcessSettings>('/sales-process/business-plan', { cache: 'no-store' });
export const saveBusinessPlanProcess = (body: BusinessPlanProcessSettings) =>
  send<BusinessPlanProcessSettings>('PUT', '/sales-process/business-plan', body);
export const loadBusinessPlanSettings = () =>
  request<BusinessPlanDeviationSettings>('/quote-approval/business-plan-settings', { cache: 'no-store' });
export const saveBusinessPlanSettings = (body: BusinessPlanDeviationSettings) =>
  send<BusinessPlanDeviationSettings>('PUT', '/quote-approval/business-plan-settings', body);

// Hợp đồng
export const listContracts = (query: ContractListQuery) =>
  request<CrmPage<ContractSummary>>(`/contracts${toQuery(query)}`, { cache: 'no-store' });
export const getContract = (id: string) => request<ContractDetail>(`/contracts/${encodeURIComponent(id)}`, { cache: 'no-store' });
export const createContract = (body: SaveContractRequest) => send<ContractDetail>('POST', '/contracts', body);
/** Dòng, giá trị hợp đồng sẽ lấy từ báo giá khi lập hợp đồng gắn báo giá. */
export const getContractQuotePreview = (quoteId: string) =>
  request<ContractQuotePreview>(`/contracts/quote-preview/${encodeURIComponent(quoteId)}`, { cache: 'no-store' });
export const updateContract = (id: string, body: Partial<SaveContractRequest>) =>
  send<ContractDetail>('PATCH', `/contracts/${encodeURIComponent(id)}`, body);
export const savePaymentTerms = (id: string, body: SavePaymentTermsRequest) =>
  send<ContractDetail>('PUT', `/contracts/${encodeURIComponent(id)}/payment-terms`, body);
// Các bước chuẩn bị hợp đồng và người ký (Cấu hình → Quy trình bán hàng)
export const loadContractProcessSettings = () => request<ContractProcessSettings>('/sales-process/contract', { cache: 'no-store' });
export const saveContractProcessSettings = (body: ContractProcessSettings) => send<ContractProcessSettings>('PUT', '/sales-process/contract', body);
export const completeContractStep = (id: string, stepId: string, body: CompleteContractStepRequest) =>
  send<ContractDetail>('POST', `/contracts/${encodeURIComponent(id)}/process-steps/${encodeURIComponent(stepId)}/complete`, body);
export const reopenContractStep = (id: string, stepId: string, body: ReopenContractStepRequest) =>
  send<ContractDetail>('POST', `/contracts/${encodeURIComponent(id)}/process-steps/${encodeURIComponent(stepId)}/reopen`, body);
export type ContractAction = 'confirm' | 'cancel' | 'complete' | 'liquidate';
export const contractAction = (id: string, action: ContractAction, body: ContractActionRequest) =>
  send<ContractDetail>('POST', `/contracts/${encodeURIComponent(id)}/${action}`, body);

// Đơn bán, kế hoạch giao
export const listOrders = (query: SalesOrderListQuery) =>
  request<CrmPage<SalesOrderSummary>>(`/orders${toQuery(query)}`, { cache: 'no-store' });
export const getOrder = (id: string) => request<SalesOrderDetail>(`/orders/${encodeURIComponent(id)}`, { cache: 'no-store' });
export const createOrder = (body: CreateSalesOrderRequest) => send<SalesOrderDetail>('POST', '/orders', body);
export const updateOrder = (id: string, body: UpdateSalesOrderRequest) =>
  send<SalesOrderDetail>('PATCH', `/orders/${encodeURIComponent(id)}`, body);
export const saveOrderInfoNote = (id: string, body: SaveOrderInfoNoteRequest) =>
  send<SalesOrderDetail>('PUT', `/orders/${encodeURIComponent(id)}/info-note`, body);
export type OrderAction = 'confirm' | 'cancel' | 'close';
/** `cancel` nhận thêm `confirmReturn` (đơn có hàng đã xuất, xem `CancelSalesOrderRequest`). */
export const orderAction = (id: string, action: OrderAction, body: CancelSalesOrderRequest) =>
  send<SalesOrderDetail>('POST', `/orders/${encodeURIComponent(id)}/${action}`, body);
export const saveDelivery = (orderId: string, deliveryId: string | null, body: SaveDeliveryPlanRequest) =>
  deliveryId
    ? send<SalesOrderDetail>('PATCH', `/orders/${encodeURIComponent(orderId)}/deliveries/${encodeURIComponent(deliveryId)}`, body)
    : send<SalesOrderDetail>('POST', `/orders/${encodeURIComponent(orderId)}/deliveries`, body);
export const deliveryAction = (
  orderId: string,
  deliveryId: string,
  action: 'request-issue' | 'cancel' | 'cancel-issue' | 'request-return',
  body: SalesOrderActionRequest,
) =>
  send<SalesOrderDetail>('POST', `/orders/${encodeURIComponent(orderId)}/deliveries/${encodeURIComponent(deliveryId)}/${action}`, body);
/** Yêu cầu xuất kho toàn bộ phần còn lại, mỗi kho một đợt; đợt gửi lỗi nằm trong `failed`. */
export const requestIssueAll = (orderId: string, body: RequestIssueAllRequest) =>
  send<RequestIssueAllResult>('POST', `/orders/${encodeURIComponent(orderId)}/request-issue-all`, body);
/** Máy chủ chỉ nhận 100 mã mỗi lần hỏi tồn (và URL quá dài bị chặn): đơn dài thì hỏi từng lô rồi gộp. */
const STOCK_IDS_PER_REQUEST = 100;
export const loadMaterialStock = async (materialIds: readonly string[]) => {
  const ids = [...new Set(materialIds)];
  const batches: string[][] = [];
  for (let start = 0; start < ids.length; start += STOCK_IDS_PER_REQUEST) batches.push(ids.slice(start, start + STOCK_IDS_PER_REQUEST));
  const results = await Promise.all(
    batches.map((batch) => request<CrmMaterialStock[]>(`/catalog/stock${toQuery({ materialIds: batch.join(',') })}`, { cache: 'no-store' })),
  );
  return results.flat();
};
/** Kho của phân hệ Kho để chọn kho xuất (T4-19); `codes` lấy thêm kho đang chọn. */
export const loadWarehouses = (codes: readonly string[] = []) =>
  request<CrmWarehouseOption[]>(`/catalog/warehouses${toQuery({ codes: codes.join(',') })}`, { cache: 'no-store' });
export const convertQuote = (quoteId: string) => send<ConvertQuoteResult>('POST', `/quotes/${encodeURIComponent(quoteId)}/convert`);
export const loadSalesSettings = () => request<SalesSettings>('/sales-settings', { cache: 'no-store' });
export const saveSalesSettings = (body: SalesSettings) => send<SalesSettings>('PUT', '/sales-settings', body);

// Công nợ, thu tiền, điều chỉnh, hạn mức (GĐ5)
export const loadAging = (query: ReceivableAgingQuery) =>
  request<CrmPage<CustomerAgingRow>>(`/receivables/aging${toQuery(query)}`, { cache: 'no-store' });
export const loadLedger = (customerId: string) =>
  request<CustomerLedger>(`/receivables/customers/${encodeURIComponent(customerId)}`, { cache: 'no-store' });
export const listReceipts = (query: ReceiptListQuery) =>
  request<CrmPage<ReceiptSummary>>(`/receipts${toQuery(query)}`, { cache: 'no-store' });
export const getReceipt = (id: string) => request<ReceiptDetail>(`/receipts/${encodeURIComponent(id)}`, { cache: 'no-store' });
export const createReceipt = (body: CreateReceiptRequest) => send<ReceiptDetail>('POST', '/receipts', body);
export const resendReceipt = (id: string, body: ResendReceiptRequest) =>
  send<ReceiptDetail>('POST', `/receipts/${encodeURIComponent(id)}/resend`, body);
export const cancelReceipt = (id: string, body: ReceiptActionRequest) =>
  send<ReceiptDetail>('POST', `/receipts/${encodeURIComponent(id)}/cancel`, body);
export const listAdjustments = (query: AdjustmentListQuery) =>
  request<CrmPage<ReceivableAdjustment>>(`/receivable-adjustments${toQuery(query)}`, { cache: 'no-store' });
export const createAdjustment = (body: CreateAdjustmentRequest) => send<ReceivableAdjustment>('POST', '/receivable-adjustments', body);
export const adjustmentAction = (id: string, action: 'approve' | 'cancel', body: AdjustmentActionRequest) =>
  send<ReceivableAdjustment>('POST', `/receivable-adjustments/${encodeURIComponent(id)}/${action}`, body);
export const loadReceivableSettings = () => request<ReceivableSettings>('/receivable-settings', { cache: 'no-store' });
export const saveReceivableSettings = (body: Partial<ReceivableSettings>) =>
  send<ReceivableSettings>('PUT', '/receivable-settings', body);
export const decideOrderCredit = (orderId: string, decision: 'approve' | 'reject', body: CreditDecisionRequest) =>
  send<SalesOrderDetail>('POST', `/orders/${encodeURIComponent(orderId)}/credit-approval/${decision}`, body);
export const triggerPaymentTerm = (contractId: string, termId: string, date?: string) =>
  send<void>('POST', `/contracts/${encodeURIComponent(contractId)}/payment-terms/${encodeURIComponent(termId)}/trigger`, { date: date || null });

/** Đường về Tenant Portal cho nút Trang chủ trên thanh bên. */
export async function loadTenantHomePath(): Promise<string> {
  try {
    const response = await authFetch('/api/auth/v1/me');
    return response.ok ? '/applications' : '/';
  } catch {
    return '/';
  }
}

// Bảo hành, đổi trả (GĐ6)
export const lookupWarranty = (query: WarrantyLookupQuery) =>
  request<WarrantyLookupItem[]>(`/warranty/lookup${toQuery(query)}`, { cache: 'no-store' });
export const loadSerialHistory = (serial: string) =>
  request<WarrantySerialHistory>(`/warranty/serials/${encodeURIComponent(serial)}/history`, { cache: 'no-store' });
export const listWarrantyCases = (query: WarrantyCaseListQuery) =>
  request<CrmPage<WarrantyCaseSummary>>(`/warranty/cases${toQuery(query)}`, { cache: 'no-store' });
export const getWarrantyCase = (id: string) =>
  request<WarrantyCaseDetail>(`/warranty/cases/${encodeURIComponent(id)}`, { cache: 'no-store' });
export const listWarrantyDeviceDocuments = (id: string) =>
  request<WarrantyDeviceDocument[]>(`/warranty/cases/${encodeURIComponent(id)}/device-documents`, { cache: 'no-store' });
export const createWarrantyCase = (body: CreateWarrantyCaseRequest) => send<WarrantyCaseDetail>('POST', '/warranty/cases', body);
/** Loại tài liệu; `includeInactive` chỉ có hiệu lực với người có `crm.manage`. */
export const listDocumentTypes = (includeInactive = false) =>
  request<CrmDocumentType[]>(`/document-types${toQuery({ includeInactive: includeInactive ? 'true' : undefined })}`, { cache: 'no-store' });
export const createDocumentType = (body: CreateDocumentTypeRequest) => send<CrmDocumentType>('POST', '/document-types', body);
export const updateDocumentType = (id: string, body: UpdateDocumentTypeRequest) =>
  send<CrmDocumentType>('PATCH', `/document-types/${encodeURIComponent(id)}`, body);

export type WarrantyAction = 'receive' | 'reject' | 'sync-documents' | 'close';
export const warrantyAction = (id: string, action: WarrantyAction, body: WarrantyActionRequest) =>
  send<WarrantyCaseDetail>('POST', `/warranty/cases/${encodeURIComponent(id)}/${action}`, body);
export const inspectWarrantyLine = (id: string, lineId: string, body: InspectWarrantyLineRequest) =>
  send<WarrantyCaseDetail>('POST', `/warranty/cases/${encodeURIComponent(id)}/lines/${encodeURIComponent(lineId)}/inspect`, body);
export const resolveWarrantyLine = (id: string, lineId: string, body: ResolveWarrantyLineRequest) =>
  send<WarrantyCaseDetail>('POST', `/warranty/cases/${encodeURIComponent(id)}/lines/${encodeURIComponent(lineId)}/resolve`, body);
export const loadWarrantySettings = () => request<WarrantySettings>('/warranty/settings', { cache: 'no-store' });
export const saveWarrantySettings = (body: WarrantySettings) => send<WarrantySettings>('PUT', '/warranty/settings', body);

// Báo cáo (GĐ7): dữ liệu đã lọc theo phạm vi của người xem ở server.
export const loadSalesReport = (query: SalesReportQuery) =>
  request<SalesReport>(`/reports/sales${toQuery(query)}`, { cache: 'no-store' });
export const loadConversionReport = (query: ConversionReportQuery) =>
  request<ConversionReport>(`/reports/conversion${toQuery(query)}`, { cache: 'no-store' });
export const loadSalesAlerts = (query: SalesAlertQuery) =>
  request<SalesAlertList>(`/reports/alerts${toQuery(query)}`, { cache: 'no-store' });
export const loadReceivableReport = (query: ReceivableReportQuery) =>
  request<ReceivableReport>(`/reports/receivables${toQuery(query)}`, { cache: 'no-store' });

// Dashboard Tổng quan: chỉ cần `crm.read`, số liệu theo phạm vi của người xem.
export const loadDashboard = (query: DashboardQuery) =>
  request<SalesDashboard>(`/dashboard${toQuery(query)}`, { cache: 'no-store' });

// Kho tài liệu (GĐ C): máy chủ chỉ cấp URL ký, trình duyệt PUT thẳng file lên kho lưu trữ.
export const listDocuments = (query: DocumentListQuery) =>
  request<CrmDocument[]>(`/documents${toQuery(query)}`, { cache: 'no-store' });
export const getDocument = (id: string) => request<CrmDocumentDetail>(`/documents/${encodeURIComponent(id)}`, { cache: 'no-store' });
export const createDocument = (body: CreateDocumentRequest) => send<CreateDocumentResponse>('POST', '/documents', body);
export const updateDocument = (id: string, body: UpdateDocumentRequest) =>
  send<CrmDocument>('PATCH', `/documents/${encodeURIComponent(id)}`, body);
export const deleteDocument = (id: string) => send<void>('DELETE', `/documents/${encodeURIComponent(id)}`);
export const createDocumentVersion = (id: string, body: CreateDocumentVersionRequest) =>
  send<DocumentUploadTicket>('POST', `/documents/${encodeURIComponent(id)}/versions`, body);
export const completeDocumentUpload = (id: string, versionId: string, body: CompleteDocumentUploadRequest) =>
  send<CrmDocumentVersion>('POST', `/documents/${encodeURIComponent(id)}/versions/${encodeURIComponent(versionId)}/complete`, body);
export const getDocumentDownload = (id: string, version?: number) =>
  request<DocumentDownloadTicket>(`/documents/${encodeURIComponent(id)}/download${toQuery({ version })}`, { cache: 'no-store' });
export const lockDocument = (id: string) => send<CrmDocument>('POST', `/documents/${encodeURIComponent(id)}/lock`);
export const unlockDocument = (id: string) => send<CrmDocument>('POST', `/documents/${encodeURIComponent(id)}/unlock`);
export const setDocumentAudience = (id: string, audience: CrmDocumentAudience) =>
  send<CrmDocument>('PATCH', `/documents/${encodeURIComponent(id)}/audience`, { audience });
export const listDocumentFolders = (entityType: string, entityId: string) =>
  request<CrmDocumentFolder[]>(`/document-folders${toQuery({ entityType, entityId })}`, { cache: 'no-store' });
export const createDocumentFolder = (body: CreateDocumentFolderRequest) => send<CrmDocumentFolder>('POST', '/document-folders', body);

// Cấu hình luồng (P2G-03, chỉ crm.manage): mọi thao tác ghi trả về danh sách luồng mới.
import type {
  AdminPipeline,
  CreatePipelineRequest,
  CreateStageRequest,
  PipelineTemplate,
  SetStageRequirementsRequest,
  UpdatePipelineRequest,
  UpdateStageRequest,
} from '@enterprise-platform/contracts-crm';

const pipelinePath = (id: string) => `/pipelines/${encodeURIComponent(id)}`;
const stagePath = (id: string, stageId: string) => `${pipelinePath(id)}/stages/${encodeURIComponent(stageId)}`;
export const listAdminPipelines = () => request<AdminPipeline[]>('/pipelines', { cache: 'no-store' });
export const listPipelineTemplates = () => request<PipelineTemplate[]>('/pipelines/templates', { cache: 'no-store' });
export const createPipeline = (body: CreatePipelineRequest) => send<AdminPipeline[]>('POST', '/pipelines', body);
export const updatePipeline = (id: string, body: UpdatePipelineRequest) => send<AdminPipeline[]>('PATCH', pipelinePath(id), body);
export const setDefaultPipeline = (id: string) => send<AdminPipeline[]>('PUT', `${pipelinePath(id)}/default`);
export const reorderPipelines = (pipelineIds: readonly string[]) => send<AdminPipeline[]>('PUT', '/pipelines/order', { pipelineIds });
export const deletePipeline = (id: string) => send<AdminPipeline[]>('DELETE', pipelinePath(id));
export const createPipelineStage = (id: string, body: CreateStageRequest) => send<AdminPipeline[]>('POST', `${pipelinePath(id)}/stages`, body);
export const updatePipelineStage = (id: string, stageId: string, body: UpdateStageRequest) => send<AdminPipeline[]>('PATCH', stagePath(id, stageId), body);
export const reorderPipelineStages = (id: string, stageIds: readonly string[]) => send<AdminPipeline[]>('PUT', `${pipelinePath(id)}/stages/order`, { stageIds });
export const deletePipelineStage = (id: string, stageId: string) => send<AdminPipeline[]>('DELETE', stagePath(id, stageId));
export const setStageTransitions = (id: string, stageId: string, toStageIds: readonly string[]) =>
  send<AdminPipeline[]>('PUT', `${stagePath(id, stageId)}/transitions`, { toStageIds });
export const setStageRequirements = (id: string, stageId: string, body: SetStageRequirementsRequest) =>
  send<AdminPipeline[]>('PUT', `${stagePath(id, stageId)}/requirements`, body);

// Mẫu báo giá, loại báo giá, mã báo giá (GĐ I; ghi cần crm.manage).
import type {
  GeneratedQuoteCode,
  QuoteCodeSettings,
  QuoteTemplate,
  QuoteType,
  SaveQuoteCodeSettingsRequest,
  SaveQuoteTemplateRequest,
  SaveQuoteTypeRequest,
} from '@enterprise-platform/contracts-crm';
import type {
  QuoteLayoutError,
  QuoteTemplateLayout,
  CrmTaskList,
  SalesOrganization,
  SalesOrganizationError,
  SalesOrganizationSummary,
  SaveQuoteTemplateLayoutRequest,
  SaveSalesOrganizationRequest,
} from '@enterprise-platform/contracts-crm';

export const getQuoteExcelSettings = () => request<QuoteExcelSettings>('/quote-excel-templates', { cache: 'no-store' });
export const saveQuoteExcelSettings = (body: QuoteExcelSettings) => send<QuoteExcelSettings>('PUT', '/quote-excel-templates', body);

export const listQuoteTemplates = (includeInactive = false) =>
  request<QuoteTemplate[]>(`/quote-templates${toQuery({ includeInactive: includeInactive ? 'true' : undefined })}`, { cache: 'no-store' });
export const createQuoteTemplate = (body: SaveQuoteTemplateRequest) => send<QuoteTemplate>('POST', '/quote-templates', body);
export const updateQuoteTemplate = (id: string, body: SaveQuoteTemplateRequest) => send<QuoteTemplate>('PUT', `/quote-templates/${encodeURIComponent(id)}`, body);
/** Bố cục in của mẫu (phase 3): đọc cần `crm.read`; lưu, xoá (`layout: null`) cần `crm.manage`. 409 `LAYOUT_CONFLICT` khi `expectedUpdatedAt` lệch. */
export const getQuoteTemplateLayout = (id: string) =>
  request<QuoteTemplateLayout>(`/quote-templates/${encodeURIComponent(id)}/layout`, { cache: 'no-store' });
export const saveQuoteTemplateLayout = (id: string, body: SaveQuoteTemplateLayoutRequest) =>
  send<QuoteTemplateLayout>('PUT', `/quote-templates/${encodeURIComponent(id)}/layout`, body);
/**
 * Tổ chức báo giá (công ty con, plan mục 16): danh sách và chi tiết cần `crm.read` (danh sách không có logo); tạo, sửa,
 * xoá cần `crm.manage`. Đã có báo giá dùng thì xoá trả 409 `SALES_ORGANIZATION_IN_USE`.
 */
export const listSalesOrganizations = (includeInactive = false) =>
  request<SalesOrganizationSummary[]>(`/sales-organizations${toQuery({ includeInactive: includeInactive ? 'true' : undefined })}`, { cache: 'no-store' });
export const getSalesOrganization = (id: string) =>
  request<SalesOrganization>(`/sales-organizations/${encodeURIComponent(id)}`, { cache: 'no-store' });
export const createSalesOrganization = (body: SaveSalesOrganizationRequest) => send<SalesOrganization>('POST', '/sales-organizations', body);
export const updateSalesOrganization = (id: string, body: SaveSalesOrganizationRequest) =>
  send<SalesOrganization>('PATCH', `/sales-organizations/${encodeURIComponent(id)}`, body);
export const deleteSalesOrganization = (id: string) => send<void>('DELETE', `/sales-organizations/${encodeURIComponent(id)}`);
export const listQuoteTypes = (includeInactive = false) =>
  request<QuoteType[]>(`/quote-types${toQuery({ includeInactive: includeInactive ? 'true' : undefined })}`, { cache: 'no-store' });
export const createQuoteType = (body: SaveQuoteTypeRequest) => send<QuoteType>('POST', '/quote-types', body);
export const updateQuoteType = (id: string, body: SaveQuoteTypeRequest) => send<QuoteType>('PUT', `/quote-types/${encodeURIComponent(id)}`, body);
export const loadQuoteCodeSettings = () => request<QuoteCodeSettings>('/quote-code-settings', { cache: 'no-store' });
export const saveQuoteCodeSettings = (body: SaveQuoteCodeSettingsRequest) => send<QuoteCodeSettings>('PUT', '/quote-code-settings', body);
export const generateQuoteCode = () => send<GeneratedQuoteCode>('POST', '/quotes/code/generate');

// Trường tuỳ biến, người theo dõi, đối tượng liên quan của báo giá (P2I-06, P2I-07)
import type {
  AddQuoteLinkRequest,
  CustomFieldDefinition,
  MyQuoteSavedColumns,
  MyQuoteSavedFields,
  MyQuoteSavedItems,
  MyQuoteSavedLayout,
  QuoteFollower,
  QuoteLink,
  SaveMyQuoteSavedColumnsRequest,
  SaveMyQuoteSavedFieldsRequest,
  SaveMyQuoteSavedItemsRequest,
  SaveMyQuoteSavedLayoutRequest,
} from '@enterprise-platform/contracts-crm';

export const listQuoteCustomFields = () =>
  request<CustomFieldDefinition[]>(`/custom-fields${toQuery({ entityType: 'quote' })}`, { cache: 'no-store' });
export const listQuoteExtraFieldLabels = () => request<string[]>('/quotes/extra-field-labels', { cache: 'no-store' });
export const getMyQuoteSavedFields = () => request<MyQuoteSavedFields>('/quote-saved-fields/me', { cache: 'no-store' });
export const saveMyQuoteSavedFields = (body: SaveMyQuoteSavedFieldsRequest) => send<MyQuoteSavedFields>('PUT', '/quote-saved-fields/me', body);
export const getMyQuoteSavedColumns = () => request<MyQuoteSavedColumns>('/quote-saved-columns/me', { cache: 'no-store' });
export const saveMyQuoteSavedColumns = (body: SaveMyQuoteSavedColumnsRequest) => send<MyQuoteSavedColumns>('PUT', '/quote-saved-columns/me', body);
export const getMyQuoteSavedLayout = () => request<MyQuoteSavedLayout>('/quote-saved-layout/me', { cache: 'no-store' });
export const saveMyQuoteSavedLayout = (body: SaveMyQuoteSavedLayoutRequest) => send<MyQuoteSavedLayout>('PUT', '/quote-saved-layout/me', body);
export const getMyQuoteSavedItems = () => request<MyQuoteSavedItems>('/quote-saved-items/me', { cache: 'no-store' });
export const saveMyQuoteSavedItems = (body: SaveMyQuoteSavedItemsRequest) => send<MyQuoteSavedItems>('PUT', '/quote-saved-items/me', body);
export const listQuoteFollowers = (quoteId: string) => request<QuoteFollower[]>(`${quotePath(quoteId)}/followers`, { cache: 'no-store' });
export const addQuoteFollower = (quoteId: string, userId: string) => send<QuoteFollower>('POST', `${quotePath(quoteId)}/followers`, { userId });
export const removeQuoteFollower = (quoteId: string, userId: string) =>
  send<void>('DELETE', `${quotePath(quoteId)}/followers/${encodeURIComponent(userId)}`);
export const listQuoteLinks = (quoteId: string) => request<QuoteLink[]>(`${quotePath(quoteId)}/links`, { cache: 'no-store' });
export const addQuoteLink = (quoteId: string, body: AddQuoteLinkRequest) => send<QuoteLink>('POST', `${quotePath(quoteId)}/links`, body);
export const removeQuoteLink = (quoteId: string, linkId: string) =>
  send<void>('DELETE', `${quotePath(quoteId)}/links/${encodeURIComponent(linkId)}`);

// Khuyến mãi và chiết khấu (P2I-11)
export const listPromotionCatalog = (query: { kind?: PromotionKind; includeInactive?: boolean } = {}) =>
  request<PromotionCatalogItem[]>(`/promotions/catalog${toQuery({ kind: query.kind, includeInactive: query.includeInactive ? 'true' : undefined })}`, {
    cache: 'no-store',
  });
export const createPromotionCatalog = (body: SavePromotionCatalogRequest) => send<PromotionCatalogItem>('POST', '/promotions/catalog', body);
export const updatePromotionCatalog = (id: string, body: SavePromotionCatalogRequest) =>
  send<PromotionCatalogItem>('PUT', `/promotions/catalog/${encodeURIComponent(id)}`, body);
export const listOpportunityPromotions = (opportunityId: string) =>
  request<OpportunityPromotion[]>(`/opportunities/${encodeURIComponent(opportunityId)}/promotions`, { cache: 'no-store' });
export const addOpportunityPromotion = (opportunityId: string, body: AddOpportunityPromotionRequest) =>
  send<OpportunityPromotion[]>('POST', `/opportunities/${encodeURIComponent(opportunityId)}/promotions`, body);
export const removeOpportunityPromotion = (opportunityId: string, linkId: string) =>
  send<OpportunityPromotion[]>('DELETE', `/opportunities/${encodeURIComponent(opportunityId)}/promotions/${encodeURIComponent(linkId)}`);
export const saveQuotePromotions = (quoteId: string, versionNo: number, body: SaveQuotePromotionsRequest) =>
  send<SaveQuotePromotionsResponse>('PUT', `/quotes/${encodeURIComponent(quoteId)}/versions/${versionNo}/promotions`, body);

// Tài liệu có sẵn đính kèm vào báo giá (Q-P2-11)
export const listQuoteDocumentCandidates = (quoteId: string, query: QuoteDocumentCandidateQuery = {}) =>
  request<QuoteDocumentCandidate[]>(`/quotes/${encodeURIComponent(quoteId)}/document-candidates${toQuery(query)}`, { cache: 'no-store' });
export const listQuoteDocumentReferences = (quoteId: string) =>
  request<QuoteDocumentReference[]>(`/quotes/${encodeURIComponent(quoteId)}/document-references`, { cache: 'no-store' });
export const addQuoteDocumentReference = (quoteId: string, body: AddQuoteDocumentReferenceRequest) =>
  send<QuoteDocumentReference[]>('POST', `/quotes/${encodeURIComponent(quoteId)}/document-references`, body);
export const removeQuoteDocumentReference = (quoteId: string, referenceId: string) =>
  send<QuoteDocumentReference[]>('DELETE', `/quotes/${encodeURIComponent(quoteId)}/document-references/${encodeURIComponent(referenceId)}`);
export const getQuoteDocumentReferenceDownload = (quoteId: string, referenceId: string, version?: number) =>
  request<DocumentDownloadTicket>(
    `/quotes/${encodeURIComponent(quoteId)}/document-references/${encodeURIComponent(referenceId)}/download${toQuery({ version })}`,
    { cache: 'no-store' },
  );
