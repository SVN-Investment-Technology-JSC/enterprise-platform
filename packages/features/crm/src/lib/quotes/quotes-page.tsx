'use client';

import {
  CRM_ASSISTANT_ACTIONS,
  CRM_LIST_PAGE_SIZE,
  QUOTE_STATUS_LABELS,
  type CreateQuoteRequest,
  type CustomFieldDefinition,
  type CustomerDetail,
  type CustomerSummary,
  type OpportunitySummary,
  type QuoteStatus,
  type QuoteSummary,
} from '@enterprise-platform/contracts-crm';
import { useAssistantSaved } from '@enterprise-platform/feature-module-shell';
import { SearchableSelect, toast } from '@enterprise-platform/shared-ui';
import { ExternalLink, FileText, Plus } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { CrmDialog, Field, StatusPill } from '../components/crm-ui';
import { QuickAddCustomer, withCustomer, type CustomerRef } from '../components/quick-add-customer';
import { SaleTargetFields } from '../components/sale-target-fields';
import { useDebounced } from '../components/use-debounced';
import { usePagedList } from '../components/use-paged-list';
import { createQuote, getCustomer, getMyQuoteSignature, getOpportunity, listCustomers, listOpportunities, listQuotes } from '../crm-api';
import { buildQuoteLayoutData, quoteExportFileName } from '../quote-layout/quote-layout.data';
import { openPickerAfterLoad } from './quote-editor';
import { buildCustomFields, buildExtraFields, generalInfoError, quoteFormErrorMessage, type CustomFieldTexts, type ExtraRow } from './quote-form-edit.model';
import { ExtraFieldsEditor } from './quote-extra-fields';
import { QuoteSignatureSection } from './quote-signature-section';
import { buildSignature, previewSignature, signatureStateOf, type SignatureState } from './quote-signature.model';
import { CustomFieldsEditor, GeneralFields, TemplatePicker, useQuoteFormLookups, type GeneralState } from './quote-form-parts';
import { labelOptions, useCrm } from '../crm-context';
import styles from '../sales.module.scss';
import { LINES_LOCKED_TEXT, QuoteLinesTable } from './quote-lines-table';
import { PICK_PRICE_LIST_FIRST, todayInVietnam, usePriceLists } from '../pricing/price-list-select';
import { todayLocalIso } from '../components/dates';
import { QuotePreviewPane, previewLayoutChoice } from './quote-preview-pane';
import { QuotePriceListField } from './quote-price-list-field';
import { QUOTE_STATUS_TONE, isQuoteExpired } from './quote.model';
import { QuoteActionBar, QuoteWorkspace, blankQuoteDetail } from './quote-workspace';
import { QuoteSellerSection } from './quote-seller-section';
import {
  EMPTY_SELLER_STATE,
  sellerErrors,
  sellerFieldErrorsOf,
  sellerPatch,
  sellerStateFromOrganization,
  withSellerDraft,
  type SellerField,
  type SellerState,
  organizationIdOf,
} from './quote-seller.model';
import { useSalesOrganization, useSalesOrganizations } from './use-sales-organizations';
import { AwaitingApprovalBlock } from '../tasks/awaiting-approval-block';
import {
  Callout,
  Card,
  ChipGroup,
  DataTable,
  DateCell,
  DetailHeader,
  FilterBar,
  FilterItem,
  FormSection,
  MoneyCell,
  NUMERIC_COLUMN,
  PageHeader,
  PersonById,
  PersonSelect,
  PrimaryCell,
  SearchInput,
  TextCell,
  toSortParam,
  useLeaveGuard,
  type DataColumn,
  type SortState,
} from '../ui';
import local from './quote-workspace.module.scss';

/** Được lập, sửa báo giá (`crm.quote.write`). */
export function useCanWriteQuote(): boolean {
  const { capabilities } = useCrm();
  return capabilities.isTenantAdmin || capabilities.canWriteQuote;
}

type QuoteScope = 'all' | 'awaiting';

const SCOPE_OPTIONS = [
  { value: 'all' as const, label: 'Tất cả báo giá' },
  { value: 'awaiting' as const, label: 'Cần tôi duyệt' },
];

/** Tên bảng (khoá nhớ độ rộng cột đã kéo). */
export const QUOTES_TABLE_ID = 'crm.quotes';

/**
 * Danh sách báo giá trong phạm vi dữ liệu: tìm theo mã báo giá, tên khách; lọc trạng thái, người phụ trách, "Cần tôi
 * duyệt" (D3-33); sắp xếp mọi cột ở server, kéo co giãn cột; phân trang theo số trang. Đầu danh sách có khối thu gọn
 * "Cần tôi duyệt".
 */
export function QuotesPage({
  onOpen,
  onCreate,
  onOpenProcedure,
}: {
  /** Mở báo giá; nhận id hoặc đoạn `quoteSub` (id kèm khối mở sẵn). */
  onOpen: (id: string) => void;
  /** Mở màn lập mới `quotes/new` (plan 9.5). */
  onCreate: () => void;
  /** Sang hồ sơ Quy trình (spec thay được); mặc định `location.assign`. */
  onOpenProcedure?: (href: string) => void;
}) {
  const { people, currentUserId } = useCrm();
  const canWrite = useCanWriteQuote();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [ownerUserId, setOwnerUserId] = useState('');
  const [scope, setScope] = useState<QuoteScope>('all');
  const [sort, setSort] = useState<SortState>();
  const [pageSize, setPageSize] = useState(CRM_LIST_PAGE_SIZE);
  const q = useDebounced(search.trim(), 350);
  const awaitingMine = scope === 'awaiting';
  const query = {
    q,
    status: (status || undefined) as QuoteStatus | undefined,
    ownerUserId,
    // Chỉ gửi khi bật: `toQuery` đổi `false` thành chuỗi "false".
    awaitingMyApproval: awaitingMine || undefined,
    sort: toSortParam(sort),
  };
  const list = usePagedList(JSON.stringify({ ...query, pageSize }), pageSize, (page) => listQuotes({ ...query, includeBranch: true, page, limit: pageSize }));
  useAssistantSaved([CRM_ASSISTANT_ACTIONS.createQuote.key], list.reload);

  const columns = useMemo<DataColumn<QuoteSummary>[]>(
    () => [
      // Không có cột mã báo giá: tên báo giá là ô chính (ô tìm kiếm vẫn tìm theo mã).
      { title: 'Tên báo giá', dataIndex: 'quoteName', width: 280, render: (value: string | null) => <PrimaryCell title={value || 'Báo giá chưa đặt tên'} /> },
      { title: 'Khách hàng', dataIndex: 'customerName', width: 240, render: (value: string) => <TextCell value={value} /> },
      { title: 'Dự án bán hàng', dataIndex: 'opportunityName', width: 200, render: (value: string | null) => <TextCell value={value} /> },
      { title: 'Phiên bản', dataIndex: 'currentVersion', width: 100, ...NUMERIC_COLUMN, render: (value: number) => <span className={local.num}>v{value}</span> },
      {
        title: 'Trạng thái',
        dataIndex: 'status',
        width: 150,
        render: (value: QuoteStatus) => <StatusPill tone={QUOTE_STATUS_TONE[value]}>{QUOTE_STATUS_LABELS[value]}</StatusPill>,
      },
      { title: 'Tổng cộng', dataIndex: 'totalAmount', width: 150, ...NUMERIC_COLUMN, render: (value: number) => <MoneyCell value={value} /> },
      {
        title: 'Hiệu lực đến',
        dataIndex: 'validUntil',
        width: 130,
        render: (value: string | null, row) => <DateCell value={value} overdue={isQuoteExpired(row, todayInVietnam())} />,
      },
      {
        title: 'Người phụ trách',
        dataIndex: 'ownerUserId',
        width: 190,
        render: (value: string) => <PersonById people={people} userId={value} />,
      },
      { title: 'Cập nhật', dataIndex: 'updatedAt', width: 150, render: (value: string) => <DateCell value={value} withTime /> },
    ],
    [people],
  );

  const filtered = Boolean(search || status || ownerUserId);
  const resetFilters = () => {
    setSearch('');
    setStatus('');
    setOwnerUserId('');
  };
  const createButton = canWrite ? (
    <button type="button" className={styles.buttonPrimary} onClick={onCreate}>
      <Plus size={15} /> Lập báo giá
    </button>
  ) : null;

  return (
    <div className={styles.page}>
      <PageHeader
        title="Báo giá"
        count={list.loading && !list.items.length ? undefined : list.total}
        description="Báo giá trong phạm vi bạn được xem. Bấm một dòng để mở, sửa dòng hàng, trình duyệt hoặc gửi khách."
        actions={createButton}
      />
      <AwaitingApprovalBlock onOpenQuote={onOpen} onOpenProcedure={onOpenProcedure} />
      <Card flush aria-label="Danh sách báo giá">
        <FilterBar active={filtered} onReset={resetFilters}>
          <ChipGroup<QuoteScope> aria-label="Phạm vi báo giá" options={SCOPE_OPTIONS} value={scope} onChange={setScope} />
          <SearchInput value={search} onChange={setSearch} placeholder="Tìm theo mã báo giá, tên khách…" aria-label="Tìm báo giá" />
          <FilterItem>
            <SearchableSelect options={labelOptions(QUOTE_STATUS_LABELS)} value={status} placeholder="Mọi trạng thái" clearable onChange={setStatus} />
          </FilterItem>
          <FilterItem wide>
            <PersonSelect people={people} currentUserId={currentUserId} value={ownerUserId} placeholder="Mọi người phụ trách" onChange={setOwnerUserId} />
          </FilterItem>
        </FilterBar>
        <DataTable<QuoteSummary>
          tableId={QUOTES_TABLE_ID}
          aria-label="Bảng báo giá"
          rowKey="id"
          columns={columns}
          rows={list.items}
          loading={list.loading}
          error={list.error}
          onRetry={list.reload}
          sort={sort}
          onSortChange={setSort}
          onRowClick={(row) => onOpen(row.id)}
          noun="báo giá"
          empty={
            filtered
              ? {
                  title: 'Không có báo giá phù hợp bộ lọc',
                  description: 'Thử bỏ bớt điều kiện lọc hoặc tìm bằng từ khác.',
                  action: (
                    <button type="button" className={styles.buttonGhost} onClick={resetFilters}>
                      Xoá bộ lọc
                    </button>
                  ),
                }
              : awaitingMine
                ? { title: 'Không có báo giá nào đang chờ bạn duyệt', description: 'Báo giá cần bạn duyệt sẽ hiện ở đây.' }
                : {
                    title: 'Chưa có báo giá nào',
                    description: canWrite ? 'Lập báo giá đầu tiên cho khách hàng hoặc dự án bán hàng.' : undefined,
                    icon: <FileText size={22} />,
                    action: createButton ?? undefined,
                  }
          }
          pagination={{ page: list.page, total: list.total, pageSize, onChange: list.goTo, onPageSizeChange: setPageSize }}
        />
      </Card>
    </div>
  );
}

/** Thông tin đang nhập của báo giá chưa có bản ghi (hộp thoại lập và màn lập mới dùng chung). */
interface NewQuoteInput {
  readonly opportunityId: string;
  readonly customerId: string;
  readonly general: GeneralState;
  readonly note: string;
  readonly custom: CustomFieldTexts;
  readonly extra: readonly ExtraRow[];
  /** Chữ ký người lập đang nhập; rỗng (chưa tải xong chữ ký đã lưu) thì không gửi, server tự điền theo người phụ trách. */
  readonly signature?: SignatureState;
  /**
   * Tổ chức báo giá (màn lập mới, plan 16.4). Rỗng (hộp thoại lập nhỏ, hoặc màn lập mới chưa tải xong danh sách tổ chức):
   * không gửi, server dùng tổ chức mặc định.
   */
  readonly seller?: SellerState;
  /** Bảng giá (màn lập mới); rỗng thì chọn sau ở báo giá, chưa chọn thì chưa thêm được dòng. */
  readonly priceListId?: string;
}

type NewQuoteCheck =
  | { readonly ok: true; readonly request: CreateQuoteRequest }
  | {
      readonly ok: false;
      readonly error: string;
      readonly nameError?: string;
      readonly sellerErrors?: Partial<Record<SellerField, string>>;
    };

/** Kiểm và dựng thân `POST /quotes` (giữ đúng kiểm của hộp thoại lập báo giá phase 2). */
function checkNewQuote(input: NewQuoteInput, fields: readonly CustomFieldDefinition[]): NewQuoteCheck {
  const { general, opportunityId, customerId } = input;
  if (!opportunityId && !customerId) return { ok: false, error: 'Vui lòng chọn dự án bán hàng hoặc khách hàng.' };
  const invalid = generalInfoError({ name: general.name, code: general.code, requireCode: false });
  if (invalid) return { ok: false, error: invalid, nameError: invalid };
  // Lập mới chỉ kiểm kiểu; trường bắt buộc kiểm khi lưu thông tin (báo giá chưa có dòng).
  const builtCustom = buildCustomFields(fields, input.custom);
  if (!builtCustom.ok) return { ok: false, error: builtCustom.error };
  const builtExtra = buildExtraFields(input.extra, fields);
  if (!builtExtra.ok) return { ok: false, error: builtExtra.error };
  const builtSignature = input.signature ? buildSignature(input.signature) : undefined;
  if (builtSignature && !builtSignature.ok) return { ok: false, error: builtSignature.error };
  const problems = input.seller ? sellerErrors(input.seller) : {};
  const firstProblem = Object.values(problems)[0];
  if (firstProblem) return { ok: false, error: firstProblem, sellerErrors: problems };
  return {
    ok: true,
    request: {
      opportunityId: opportunityId || null,
      customerId: opportunityId ? null : customerId,
      validUntil: general.validUntil || null,
      note: input.note.trim() || null,
      code: general.code.trim() || null,
      quoteName: general.name.trim(),
      quoteDate: general.quoteDate || null,
      templateId: general.templateId || null,
      quoteTypeId: general.typeId || null,
      customFields: builtCustom.values,
      ...(builtExtra.fields.length ? { extraFields: builtExtra.fields } : {}),
      ...(builtSignature?.ok ? { signature: builtSignature.signature } : {}),
      ...(input.seller ? sellerPatch(input.seller) : {}),
      ...(input.priceListId ? { priceListId: input.priceListId } : {}),
    },
  };
}

/** Dữ liệu hộp thoại chuyển sang màn lập mới khi bấm "Mở màn đầy đủ"; màn lập mới đọc một lần rồi xoá. */
let fullScreenHandoff: NewQuoteInput | undefined;

/** Đường dẫn hash của màn lập mới, có điền sẵn khách hoặc dự án (plan 9.5). */
export function newQuoteHash(params: { customerId?: string; opportunityId?: string } = {}): string {
  const query = new URLSearchParams();
  if (params.opportunityId) query.set('opportunityId', params.opportunityId);
  else if (params.customerId) query.set('customerId', params.customerId);
  const text = query.toString();
  return text ? `new?${text}` : 'new';
}

/**
 * Lựa chọn khách hàng: mã khách để ở `description` vì `SearchableSelect` chỉ tìm theo nhãn, giá trị và mô tả
 * (không tìm theo `badge`), để gõ mã "QA-CRM-KH01" cũng ra khách.
 */
export function customerOptions(customers: readonly Pick<CustomerSummary, 'id' | 'name' | 'code'>[]) {
  return customers.map((item) => ({ value: item.id, label: item.name, description: item.code }));
}

const EMPTY_GENERAL: GeneralState = { code: '', name: '', quoteDate: '', validUntil: '', templateId: '', typeId: '' };

/** Thông tin chung của báo giá lập mới: ngày báo giá điền sẵn hôm nay (sửa lại nếu cần). */
const newGeneral = (): GeneralState => ({ ...EMPTY_GENERAL, quoteDate: todayLocalIso() });

/** Chọn sẵn mẫu và loại mặc định khi tải xong; báo giá cũ hoặc tenant chưa cấu hình thì để trống. */
function useDefaultTemplate(lookups: ReturnType<typeof useQuoteFormLookups>, setGeneral: (update: (current: GeneralState) => GeneralState) => void) {
  useEffect(() => {
    if (!lookups.loaded) return;
    setGeneral((current) => ({
      ...current,
      templateId: current.templateId || lookups.templates.find((item) => item.isDefault)?.id || '',
      typeId: current.typeId || lookups.types.find((item) => item.isDefault)?.id || '',
    }));
  }, [lookups.loaded, lookups.templates, lookups.types, setGeneral]);
}

/**
 * Lập báo giá cho một cơ hội (khách lấy theo cơ hội) hoặc thẳng cho một khách.
 * `opportunityId` truyền sẵn khi mở từ màn cơ hội. "Mở màn đầy đủ" chuyển sang màn lập 2 cột, giữ dữ liệu đã nhập.
 */
export function CreateQuoteDialog({
  opportunityId: fixedOpportunityId,
  draft,
  onClose,
  onCreated,
  onOpenFull,
}: {
  opportunityId?: string;
  /** Bản nháp Trợ lý gửi vào form đang mở: chỉ ghi đè các ô có trong đó. */
  draft?: Partial<Record<string, string>>;
  onClose: () => void;
  onCreated: (id: string, code: string) => void;
  /** Mở màn lập mới với hash đã dựng (`new?...`); mặc định đổi `location.hash` sang `#quotes/<hash>`. */
  onOpenFull?: (hash: string) => void;
}) {
  const [customerId, setCustomerId] = useState('');
  const [opportunityId, setOpportunityId] = useState(fixedOpportunityId ?? '');
  const lookups = useQuoteFormLookups();
  const [initialGeneral] = useState(newGeneral);
  const [general, setGeneral] = useState<GeneralState>(initialGeneral);
  const [custom, setCustom] = useState<CustomFieldTexts>({});
  const [extra, setExtra] = useState<readonly ExtraRow[]>([]);
  const [nameError, setNameError] = useState<string>();
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!draft) return;
    setCustomerId((current) => draft.customerId ?? current);
    setOpportunityId((current) => draft.opportunityId ?? current);
    setNote((current) => draft.note ?? current);
    setGeneral((current) => ({
      ...current,
      name: draft.quoteName ?? current.name,
      quoteDate: draft.quoteDate ?? current.quoteDate,
      validUntil: draft.validUntil ?? current.validUntil,
    }));
  }, [draft]);

  useDefaultTemplate(lookups, setGeneral);

  async function save() {
    const checked = checkNewQuote({ opportunityId, customerId, general, note, custom, extra }, lookups.fields);
    if (!checked.ok) {
      setNameError(checked.nameError);
      return setError(checked.error);
    }
    setNameError(undefined);
    setSaving(true);
    setError(undefined);
    try {
      const created = await createQuote(checked.request);
      toast.success(`Đã lập báo giá ${created.code}.`);
      onCreated(created.id, created.code);
    } catch (cause) {
      setError(quoteFormErrorMessage(cause, 'Không lập được báo giá.'));
    } finally {
      setSaving(false);
    }
  }

  function openFull() {
    fullScreenHandoff = { opportunityId, customerId, general, note, custom, extra };
    const hash = newQuoteHash({ opportunityId: opportunityId || undefined, customerId: customerId || undefined });
    onClose();
    if (onOpenFull) onOpenFull(hash);
    else window.location.hash = `quotes/${hash}`;
  }

  const dirty = Boolean(
    (!fixedOpportunityId && opportunityId) ||
      customerId ||
      general.code.trim() ||
      general.name.trim() ||
      general.quoteDate !== initialGeneral.quoteDate ||
      general.validUntil ||
      note.trim() ||
      Object.values(custom).some((value) => value.trim()),
  );

  return (
    <CrmDialog
      open
      wide
      drawer
      title="Lập báo giá"
      subtitle="Lập nhanh thông tin chung; dòng hàng thêm ở màn báo giá sau khi lập."
      submitLabel="Lập báo giá"
      cancelLabel="Huỷ bỏ"
      submitting={saving}
      dirty={dirty}
      error={error}
      footerStart={
        <button type="button" className={styles.linkButton} disabled={saving} onClick={openFull}>
          <ExternalLink size={14} aria-hidden="true" /> Mở màn đầy đủ
        </button>
      }
      onClose={onClose}
      onSubmit={() => void save()}
    >
      {fixedOpportunityId ? null : (
        <FormSection title="Báo giá cho" hint="Chọn dự án bán hàng (khách lấy theo dự án) hoặc chọn thẳng khách hàng.">
          <SaleTargetFields
            openOnly
            customerId={customerId}
            opportunityId={opportunityId}
            onCustomerChange={setCustomerId}
            onOpportunityChange={setOpportunityId}
          />
        </FormSection>
      )}
      <FormSection title="Thông tin chung" columns={1}>
        <GeneralFields
          value={general}
          onChange={setGeneral}
          templates={lookups.templates}
          types={lookups.types}
          codeEditable
          generateCode
          nameError={nameError}
        />
      </FormSection>
      <FormSection title="Nội dung in kèm" columns={1}>
        <Field label="Ghi chú" wide>
          <textarea className={styles.textarea} rows={2} maxLength={4000} placeholder="In ở mục Ghi chú của báo giá" value={note} onChange={(event) => setNote(event.target.value)} />
        </Field>
        <CustomFieldsEditor definitions={lookups.fields} texts={custom} missing={[]} onChange={setCustom} />
        <ExtraFieldsEditor
          rows={extra}
          definitions={lookups.fields}
          custom={custom}
          onChange={(next) => {
            if (next.extra) setExtra(next.extra);
            if (next.custom) setCustom(next.custom);
          }}
        />
      </FormSection>
    </CrmDialog>
  );
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const NEW_QUOTE_FORBIDDEN_TEXT = 'Bạn không có quyền lập báo giá.';

/**
 * Màn lập báo giá 2 cột `quotes/new` (plan 9.5, task P3C4-06). Báo giá chưa có bản ghi: chỉ có thông tin chung, dòng
 * hàng khoá đến khi lưu; xem trước đã dựng theo mẫu đang chọn. Lưu (hoặc bấm + ở dòng hàng) thì lập báo giá rồi
 * `onCreated` (màn gọi chuyển trang thay lịch sử). `customerId`, `opportunityId` sai hoặc không có thì bỏ qua.
 */
export function NewQuoteScreen(props: { customerId?: string; opportunityId?: string; onBack: () => void; onCreated: (id: string) => void }) {
  const canWrite = useCanWriteQuote();
  if (!canWrite) {
    return (
      <div className={styles.page}>
        <DetailHeader backLabel="Danh sách báo giá" onBack={props.onBack} title="Lập báo giá" />
        <Callout tone="danger" role="alert">
          {NEW_QUOTE_FORBIDDEN_TEXT}
        </Callout>
      </div>
    );
  }
  return <NewQuoteForm {...props} />;
}

function NewQuoteForm({
  customerId: queryCustomerId,
  opportunityId: queryOpportunityId,
  onBack,
  onCreated,
}: {
  customerId?: string;
  opportunityId?: string;
  onBack: () => void;
  onCreated: (id: string) => void;
}) {
  const { people, currentUserId } = useCrm();
  const lookups = useQuoteFormLookups();
  const [handoff] = useState(() => fullScreenHandoff);
  const [customers, setCustomers] = useState<readonly CustomerRef[]>([]);
  const [opportunities, setOpportunities] = useState<readonly OpportunitySummary[]>([]);
  const [customerId, setCustomerId] = useState(handoff?.customerId ?? '');
  const [opportunityId, setOpportunityId] = useState(handoff?.opportunityId ?? '');
  const [general, setGeneral] = useState<GeneralState>(() => handoff?.general ?? newGeneral());
  const [note, setNote] = useState(handoff?.note ?? '');
  const [custom, setCustom] = useState<CustomFieldTexts>(handoff?.custom ?? {});
  const [extra, setExtra] = useState<readonly ExtraRow[]>(handoff?.extra ?? []);
  /** Chữ ký người lập: tự điền từ chữ ký đã lưu của người đang đăng nhập khi tải xong. */
  const [signature, setSignature] = useState<SignatureState | undefined>(handoff?.signature);
  /** Rỗng cho tới khi chọn sẵn tổ chức mặc định (hoặc người lập chọn); khi đó lập báo giá không gửi tổ chức. */
  const [seller, setSeller] = useState<SellerState | undefined>(handoff?.seller);
  const [priceListId, setPriceListId] = useState(handoff?.priceListId ?? '');
  const { lists: priceLists, loaded: priceListsLoaded } = usePriceLists();
  const priceDate = todayInVietnam();
  const [sellerFieldErrors, setSellerFieldErrors] = useState<Partial<Record<SellerField, string>>>({});
  const { organizations, loaded: organizationsLoaded } = useSalesOrganizations();
  const [touched, setTouched] = useState(Boolean(handoff));
  const [customer, setCustomer] = useState<CustomerDetail | null>(null);
  const [nameError, setNameError] = useState<string>();
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  // Chặn bấm Lưu hai lần thật nhanh (state chưa kịp cập nhật) để chỉ tạo một báo giá.
  const creating = useRef(false);
  // Rời trang (tải lại, đóng tab) khi đã nhập mà chưa lưu: trình duyệt hỏi lại.
  useLeaveGuard(touched && !saving);

  useEffect(() => {
    listCustomers({ limit: 100 })
      .then((page) => setCustomers((current) => mergeById(page.items, current)))
      .catch(() => undefined);
    listOpportunities({ limit: 100 })
      .then((page) =>
        setOpportunities((current) => mergeById(page.items.filter((item) => item.stage !== 'WON' && item.stage !== 'LOST'), current)),
      )
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    fullScreenHandoff = undefined;
  }, []);

  // Chữ ký người lập: tự điền từ chữ ký đã lưu của người đăng nhập (chưa có hoặc tải lỗi thì để trống, vẫn nhập tay được).
  useEffect(() => {
    if (handoff?.signature) return undefined;
    let active = true;
    getMyQuoteSignature()
      .then((mine) => active && setSignature((current) => current ?? signatureStateOf(mine.signature)))
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [handoff]);

  // Tham số trên đường dẫn: chỉ nhận id dạng uuid đọc được; sai hoặc không có thì bỏ qua, không báo lỗi trang.
  useEffect(() => {
    if (queryOpportunityId && UUID_PATTERN.test(queryOpportunityId)) {
      getOpportunity(queryOpportunityId)
        .then((found) => {
          setOpportunities((current) => mergeById(current, [found]));
          setOpportunityId(found.id);
        })
        .catch(() => undefined);
    } else if (queryCustomerId && UUID_PATTERN.test(queryCustomerId)) {
      getCustomer(queryCustomerId)
        .then((found) => {
          setCustomers((current) => mergeById(current, [found]));
          setCustomerId(found.id);
        })
        .catch(() => undefined);
    }
  }, [queryCustomerId, queryOpportunityId]);

  useDefaultTemplate(lookups, setGeneral);

  // Chọn sẵn tổ chức mặc định một lần khi tải xong danh sách (D3-26); không có mặc định thì để trống.
  useEffect(() => {
    if (!organizationsLoaded) return;
    setSeller((current) => {
      if (current) return current;
      const fallback = organizations.find((item) => item.isDefault);
      return fallback ? sellerStateFromOrganization(fallback) : EMPTY_SELLER_STATE;
    });
  }, [organizationsLoaded, organizations]);

  const opportunity = opportunities.find((item) => item.id === opportunityId);
  const effectiveCustomerId = opportunityId ? (opportunity?.customerId ?? '') : customerId;
  useEffect(() => {
    if (!effectiveCustomerId) {
      setCustomer(null);
      return undefined;
    }
    let active = true;
    getCustomer(effectiveCustomerId)
      .then((next) => active && setCustomer(next))
      .catch(() => active && setCustomer(null));
    return () => {
      active = false;
    };
  }, [effectiveCustomerId]);

  const input = useMemo<NewQuoteInput>(
    () => ({ opportunityId, customerId, general, note, custom, extra, signature, seller, priceListId }),
    [opportunityId, customerId, general, note, custom, extra, signature, seller, priceListId],
  );
  const previewInput = useDebounced(input, 300);
  const chosenOrganization = useSalesOrganization(previewInput.seller ? organizationIdOf(previewInput.seller) : null);
  const summary = customers.find((item) => item.id === effectiveCustomerId);
  const { templates, types, fields } = lookups;
  const previewData = useMemo(() => {
    const built = buildCustomFields(fields, previewInput.custom);
    const builtExtra = buildExtraFields(previewInput.extra, fields);
    const shownCustomer = customer ?? summary ?? (opportunity ? { id: opportunity.customerId, code: opportunity.customerCode, name: opportunity.customerName } : null);
    const detail = blankQuoteDetail({
      general: previewInput.general,
      note: previewInput.note,
      customFields: built.ok ? built.values : {},
      extraFields: builtExtra.ok ? builtExtra.fields : [],
      signature: previewSignature(previewInput.signature),
      customer: shownCustomer,
      opportunity: opportunity ? { id: opportunity.id, name: opportunity.name } : null,
      priceList: priceLists.find((item) => item.id === previewInput.priceListId) ?? null,
      ownerUserId: opportunity?.ownerUserId ?? currentUserId ?? '',
      templates,
      types,
      today: new Date().toISOString(),
    });
    return buildQuoteLayoutData({
      detail: withSellerDraft(detail, previewInput.seller ?? EMPTY_SELLER_STATE, chosenOrganization),
      customer,
      people,
      customFields: fields,
    });
  }, [previewInput, chosenOrganization, templates, types, fields, customer, summary, opportunity, priceLists, people, currentUserId]);

  const change = <T,>(setter: (value: T) => void) => (value: T) => {
    setter(value);
    setTouched(true);
  };

  /** Lập báo giá; `pickSearch` có giá trị (kể cả chuỗi rỗng) là bấm + ở dòng hàng: mở chọn mặt hàng sau khi lập. */
  async function create(pickSearch?: string) {
    if (creating.current) return;
    const checked = checkNewQuote(input, lookups.fields);
    if (!checked.ok) {
      setNameError(checked.nameError);
      setSellerFieldErrors(checked.sellerErrors ?? {});
      setError(checked.error);
      return;
    }
    setNameError(undefined);
    setSellerFieldErrors({});
    setError(undefined);
    creating.current = true;
    setSaving(true);
    try {
      const created = await createQuote(checked.request);
      toast.success(`Đã lập báo giá ${created.code}.`);
      if (pickSearch !== undefined) openPickerAfterLoad(created.id, pickSearch);
      onCreated(created.id);
    } catch (cause) {
      setSellerFieldErrors(sellerFieldErrorsOf(cause));
      setError(quoteFormErrorMessage(cause, 'Không lập được báo giá.'));
      toast.error(quoteFormErrorMessage(cause, 'Không lập được báo giá.'));
    } finally {
      creating.current = false;
      setSaving(false);
    }
  }

  const selectedTemplate = lookups.templates.find((item) => item.id === general.templateId);

  const header = (
    <DetailHeader
      backLabel="Danh sách báo giá"
      onBack={onBack}
      status={<StatusPill tone="neutral">Chưa lưu</StatusPill>}
      eyebrow={<span className={local.versionText}>Báo giá mới</span>}
      title="Lập báo giá"
      meta={<span className={local.hint}>Nhập thông tin chung rồi bấm Lưu; dòng hàng thêm được ngay sau khi lưu.</span>}
    />
  );

  const left = (
    <>
      <QuoteSellerSection
        value={seller ?? EMPTY_SELLER_STATE}
        onChange={(next) => {
          change(setSeller)(next);
          setSellerFieldErrors({});
        }}
        editable
        organizations={organizations}
        errors={sellerFieldErrors}
      />
      <QuoteSignatureSection value={signature ?? signatureStateOf(null)} onChange={change(setSignature)} editable loading={signature === undefined} />
      <Card title="Thông tin chung" aria-label="Thông tin báo giá">
        {error ? (
          <Callout tone="danger" role="alert">
            {error}
          </Callout>
        ) : null}
        <FormSection title="Báo giá cho" hint="Chọn dự án bán hàng (khách lấy theo dự án) hoặc chọn thẳng khách hàng.">
          <Field label="Dự án bán hàng">
            <SearchableSelect
              options={opportunities.map((item) => ({ value: item.id, label: item.name, description: item.customerName }))}
              value={opportunityId}
              placeholder="Không gắn dự án bán hàng"
              clearable
              onChange={change(setOpportunityId)}
            />
          </Field>
          <Field label="Báo giá đến (khách hàng)" required={!opportunityId}>
            <QuickAddCustomer
              disabled={Boolean(opportunityId)}
              onChosen={(created) => {
                setCustomers((current) => withCustomer(current, created));
                change(setCustomerId)(created.id);
              }}
            >
              <SearchableSelect
                options={customerOptions(customers)}
                value={opportunityId ? (opportunity?.customerId ?? '') : customerId}
                placeholder={opportunityId ? (opportunity?.customerName ?? 'Theo dự án bán hàng') : 'Chọn khách hàng'}
                disabled={Boolean(opportunityId)}
                clearable
                onChange={change(setCustomerId)}
              />
            </QuickAddCustomer>
          </Field>
        </FormSection>
        <FormSection title="Nội dung báo giá" columns={1}>
          <GeneralFields
            value={general}
            onChange={change(setGeneral)}
            templates={lookups.templates}
            types={lookups.types}
            codeEditable
            generateCode
            nameError={nameError}
            showTemplate={false}
            before={<QuotePriceListField lists={priceLists} loaded={priceListsLoaded} date={priceDate} value={priceListId} onChange={change(setPriceListId)} />}
          />
        </FormSection>
        <FormSection title="Nội dung in kèm" columns={1}>
          <Field label="Ghi chú" wide>
            <textarea className={styles.textarea} rows={2} maxLength={4000} placeholder="In ở mục Ghi chú của báo giá" value={note} onChange={(event) => change(setNote)(event.target.value)} />
          </Field>
          {lookups.fields.length ? <CustomFieldsEditor definitions={lookups.fields} texts={custom} missing={[]} onChange={change(setCustom)} /> : null}
          <ExtraFieldsEditor
            rows={extra}
            definitions={lookups.fields}
            custom={custom}
            onChange={(next) => {
              if (next.extra) change(setExtra)(next.extra);
              if (next.custom) change(setCustom)(next.custom);
            }}
          />
        </FormSection>
      </Card>
      <QuoteLinesTable
        title="Dòng hàng"
        lines={[]}
        editable={false}
        busy={saving}
        lockedText={LINES_LOCKED_TEXT}
        addBlockedText={priceListId ? undefined : PICK_PRICE_LIST_FIRST}
        onAdd={(search) => void create(search)}
        onInsert={() => undefined}
        onEdit={() => undefined}
        onView={() => undefined}
        onRemove={() => undefined}
      />
    </>
  );

  return (
    <QuoteWorkspace
      header={header}
      left={left}
      summary={<span>Báo giá mới · chưa lưu</span>}
      preview={
        <QuotePreviewPane
          choice={previewLayoutChoice(undefined)}
          templateId={general.templateId || null}
          templateName={selectedTemplate?.name}
          templateHasLayout={selectedTemplate?.hasLayout}
          templatePicker={
            <TemplatePicker
              templates={lookups.templates}
              value={general.templateId}
              onChange={(templateId) => change(setGeneral)({ ...general, templateId })}
            />
          }
          data={previewData}
          fileName={quoteExportFileName(general.code, 1)}
        />
      }
      actions={
        <QuoteActionBar
          dirty={touched}
          busy={saving}
          canCancel
          canSave
          canSubmit={false}
          canSend={false}
          submitHint="Lưu báo giá và thêm dòng hàng trước khi trình duyệt."
          cancelMessage="Báo giá chưa được lập; các thông tin vừa nhập sẽ mất."
          onCancel={onBack}
          onSave={() => void create()}
          onSubmit={() => undefined}
          onSend={() => undefined}
        />
      }
    />
  );
}

/** Gộp hai danh sách theo id, giữ thứ tự danh sách đầu. */
function mergeById<T extends { readonly id: string }>(first: readonly T[], second: readonly T[]): T[] {
  const seen = new Set(first.map((item) => item.id));
  return [...first, ...second.filter((item) => !seen.has(item.id))];
}
