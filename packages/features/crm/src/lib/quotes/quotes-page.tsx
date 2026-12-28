'use client';

import {
  CRM_ASSISTANT_ACTIONS,
  CRM_LIST_PAGE_SIZE,
  QUOTE_STATUS_LABELS,
  QUOTE_SIGNALS,
  type QuoteListQuery,
  type CreateQuoteRequest,
  type CustomFieldDefinition,
  type CustomerDetail,
  type QuoteSignal,
  type QuoteStatus,
  type QuoteSummary,
} from '@enterprise-platform/contracts-crm';
import { useAssistantSaved } from '@enterprise-platform/feature-module-shell';
import { SearchableSelect, toast } from '@enterprise-platform/shared-ui';
import { Clock3, ExternalLink, FileSpreadsheet, FileText, Plus } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { CrmDialog, StatusPill } from '../components/crm-ui';
import { QuoteTargetFields, useQuoteTarget, type QuoteTarget } from './quote-target';
import { useDebounced } from '../components/use-debounced';
import { usePagedList } from '../components/use-paged-list';
import { createQuote, getCustomer, listQuotes } from '../crm-api';
import { buildQuoteLayoutData, quoteExportFileName } from '../quote-layout/quote-layout.data';
import { openPickerAfterLoad } from './quote-editor';
import { buildCustomFields, buildExtraFields, generalInfoError, quoteFormErrorMessage, type CustomFieldTexts, type ExtraRow } from './quote-form-edit.model';
import { ExtraFieldsEditor } from './quote-extra-fields';
import { useNewQuoteSavedFields } from './use-my-saved-fields';
import { GeneralFields, TemplatePicker, useQuoteFormLookups, type GeneralState } from './quote-form-parts';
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
  CodeCell,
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
import listStyles from './quote-list.module.scss';
import { TestinghubInboundBlock } from './testinghub-inbound-block';

export { customerOptions } from './quote-target';

/** Được lập, sửa báo giá (`crm.quote.write`). */
export function useCanWriteQuote(): boolean {
  const { capabilities } = useCrm();
  return capabilities.isTenantAdmin || capabilities.canWriteQuote;
}

type QuoteScope = 'all' | 'awaiting' | 'tracking';

const SIGNAL_TONES = {
  ACTIVE: 'neutral',
  LIKELY: 'success',
  HELP: 'warning',
  ADVICE: 'info',
  ANSWERED: 'success',
} as const satisfies Record<QuoteSignal, string>;

function TrackingCell({ tracking }: Pick<QuoteSummary, 'tracking'>) {
  const state = tracking?.latest;
  const overdue = !!state?.nextAt && Date.parse(state.nextAt) < Date.now();
  return (
    <div className={listStyles.stack}>
      <div className={listStyles.signals}>
        {state ? (
          <StatusPill tone={SIGNAL_TONES[state.signal]}>{QUOTE_SIGNALS[state.signal]}</StatusPill>
        ) : (
          <span className={listStyles.muted}>Chưa cập nhật</span>
        )}
        {!!tracking?.feedbackCount && (
          <span className={listStyles.feedback}>
            <FileSpreadsheet size={14} aria-hidden />
            Excel · {tracking.feedbackCount} khác biệt
          </span>
        )}
      </div>
      {state?.text && (
        <span className={listStyles.note} title={state.text}>
          {state.text}
        </span>
      )}
      {state?.nextAt && (
        <span className={overdue ? listStyles.overdue : listStyles.due}>
          <Clock3 size={13} aria-hidden />
          {overdue ? 'Quá hẹn' : 'Hẹn tiếp'} <DateCell value={state.nextAt} withTime />
        </span>
      )}
    </div>
  );
}

const FOLLOW_FILTERS = [
  { value: 'open', label: 'Tất cả đang theo' },
  { value: 'feedback', label: 'Có phản hồi Excel' },
  { value: 'help', label: 'Cần hỗ trợ' },
  { value: 'likely', label: 'Khả thi' },
  { value: 'overdue', label: 'Quá hẹn' },
];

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
  const { people, currentUserId, capabilities } = useCrm();
  const canWrite = useCanWriteQuote();
  const manager = capabilities.canApproveQuote || capabilities.canManage || capabilities.isTenantAdmin;
  const [track, setTrack] = useState<NonNullable<QuoteListQuery['tracking']>>('open');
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
    tracking: scope === 'tracking' ? track : undefined,
    sort: toSortParam(sort),
  };
  const list = usePagedList(JSON.stringify({ ...query, pageSize }), pageSize, (page) => listQuotes({ ...query, includeBranch: true, page, limit: pageSize }));
  useAssistantSaved([CRM_ASSISTANT_ACTIONS.createQuote.key], list.reload);
  const refreshList = useRef(list.reload);
  useEffect(() => {
    refreshList.current = list.reload;
  });
  useEffect(() => {
    if (scope !== 'tracking') return;
    const timer = setInterval(() => {
      if (!document.hidden) refreshList.current();
    }, 60000);
    return () => clearInterval(timer);
  }, [scope]);

  const columns = useMemo<DataColumn<QuoteSummary>[]>(() => {
    const owner: DataColumn<QuoteSummary> = {
      title: scope === 'tracking' ? 'Sales' : 'Người phụ trách',
      dataIndex: 'ownerUserId',
      width: 218,
      className: listStyles.owner,
      render: (value: string) => <PersonById people={people} userId={value} />,
    };
    const updated: DataColumn<QuoteSummary> = {
      title: 'Cập nhật',
      dataIndex: 'updatedAt',
      width: 156,
      minWidth: 146,
      render: (value: string) => <DateCell value={value} withTime />,
    };
    if (scope === 'tracking') {
      return [
        {
          title: 'Báo giá / Khách hàng',
          dataIndex: 'quoteName',
          width: 272,
          render: (_, row) => (
            <div className={listStyles.stack}>
              <PrimaryCell title={row.quoteName || row.opportunityName || 'Báo giá chưa đặt tên'} />
              <TextCell value={row.customerName} />
              {row.quoteName && row.opportunityName && row.opportunityName !== row.quoteName && (
                <span className={listStyles.muted}>Dự án · {row.opportunityName}</span>
              )}
              <span className={listStyles.muted}>
                <CodeCell value={row.code} /> · V{row.currentVersion}
              </span>
            </div>
          ),
        },
        owner,
        {
          title: 'Theo dõi và hỗ trợ',
          dataIndex: 'tracking',
          width: 342,
          minWidth: 216,
          render: (_, row) => <TrackingCell tracking={row.tracking} />,
        },
        {
          title: 'Lần gửi gần nhất',
          key: 'sent',
          sortKey: false,
          width: 158,
          minWidth: 138,
          ...NUMERIC_COLUMN,
          render: (_, row) => {
            const sent = row.tracking?.lastSent;
            return sent ? (
              <div className={listStyles.amount}>
                <span className={listStyles.muted}>Phiên bản {sent.version}</span>
                <MoneyCell value={sent.total} />
              </div>
            ) : (
              <span className={listStyles.muted}>Chưa gửi</span>
            );
          },
        },
        {
          title: 'Bản hiện tại',
          dataIndex: 'totalAmount',
          width: 166,
          minWidth: 152,
          ...NUMERIC_COLUMN,
          render: (_, row) => (
            <div className={listStyles.amount}>
              <StatusPill tone={QUOTE_STATUS_TONE[row.status]}>{QUOTE_STATUS_LABELS[row.status]}</StatusPill>
              <MoneyCell value={row.totalAmount} />
            </div>
          ),
        },
        updated,
      ];
    }
    return [
      // Không có cột mã báo giá: tên báo giá là ô chính (ô tìm kiếm vẫn tìm theo mã).
      { title: 'Tên báo giá', dataIndex: 'quoteName', width: 254, render: (value: string | null) => <PrimaryCell title={value || 'Báo giá chưa đặt tên'} /> },
      { title: 'Khách hàng', dataIndex: 'customerName', width: 194, render: (value: string) => <TextCell value={value} /> },
      { title: 'Dự án bán hàng', dataIndex: 'opportunityName', width: 200, render: (value: string | null) => <TextCell value={value} /> },
      { title: 'Phiên bản', dataIndex: 'currentVersion', width: 114, ...NUMERIC_COLUMN, render: (value: number) => <span className={local.num}>V{value}</span> },
      {
        title: 'Trạng thái',
        dataIndex: 'status',
        width: 152,
        minWidth: 152,
        render: (value: QuoteStatus) => <StatusPill tone={QUOTE_STATUS_TONE[value]}>{QUOTE_STATUS_LABELS[value]}</StatusPill>,
      },
      { title: 'Tổng cộng', dataIndex: 'totalAmount', width: 146, minWidth: 138, ...NUMERIC_COLUMN, render: (value: number) => <MoneyCell value={value} /> },
      {
        title: 'Hiệu lực đến',
        dataIndex: 'validUntil',
        width: 136,
        minWidth: 104,
        render: (value: string | null, row) => <DateCell value={value} overdue={isQuoteExpired(row, todayInVietnam())} />,
      },
      owner,
      updated,
    ];
  }, [people, scope]);

  const filtered = Boolean(search || status || ownerUserId || (scope === 'tracking' && track !== 'open'));
  const resetFilters = () => {
    setSearch('');
    setStatus('');
    setOwnerUserId('');
    setTrack('open');
  };
  const createButton = canWrite ? (
    <button type="button" className={`${styles.buttonPrimary} ${listStyles.create}`} onClick={onCreate}>
      <Plus size={15} /> Lập báo giá
    </button>
  ) : null;

  return (
    <div className={`${styles.page} ${listStyles.page}`}>
      <PageHeader
        title="Báo giá"
        count={list.loading && !list.items.length ? undefined : list.total}
        actions={createButton}
      />
      <AwaitingApprovalBlock onOpenQuote={onOpen} onOpenProcedure={onOpenProcedure} />
      {canWrite ? <TestinghubInboundBlock /> : null}
      <Card flush className={listStyles.card} aria-label="Danh sách báo giá">
        <FilterBar active={filtered} onReset={resetFilters}>
          <ChipGroup<QuoteScope>
            aria-label="Phạm vi báo giá"
            options={canWrite || manager ? [...SCOPE_OPTIONS, { value: 'tracking', label: manager ? 'Theo dõi nhóm' : 'Đang theo' }] : SCOPE_OPTIONS}
            value={scope}
            onChange={(value) => {
              setScope(value);
              setSort(undefined);
              resetFilters();
            }}
          />
          <div className={listStyles.filters}>
            <SearchInput value={search} onChange={setSearch} placeholder="Tìm theo mã báo giá, tên khách…" aria-label="Tìm báo giá" />
            {scope === 'tracking' && (
              <FilterItem>
                <SearchableSelect
                  options={FOLLOW_FILTERS}
                  value={track}
                  placeholder="Tình hình theo dõi"
                  height={38}
                  clearable={false}
                  searchInDropdown
                  hideDropdownSearch
                  onChange={(value) => setTrack(value as NonNullable<QuoteListQuery['tracking']>)}
                />
              </FilterItem>
            )}
            <FilterItem>
              <SearchableSelect
                options={labelOptions(QUOTE_STATUS_LABELS)}
                value={status}
                placeholder="Mọi trạng thái"
                height={38}
                clearable
                onChange={setStatus}
              />
            </FilterItem>
            {(scope !== 'tracking' || manager) && (
              <FilterItem wide>
                <PersonSelect
                  people={people}
                  currentUserId={currentUserId}
                  value={ownerUserId}
                  placeholder="Mọi người phụ trách"
                  height={38}
                  onChange={setOwnerUserId}
                />
              </FilterItem>
            )}
          </div>
        </FilterBar>
        <DataTable<QuoteSummary>
          tableId={scope === 'tracking' ? 'crm.quotes.tracking' : QUOTES_TABLE_ID}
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
              : scope === 'tracking'
                ? { title: 'Chưa có báo giá đang theo dõi' }
                : awaitingMine
                  ? { title: 'Không có báo giá nào đang chờ bạn duyệt' }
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
interface NewQuoteInput extends QuoteTarget {
  readonly general: GeneralState;
  readonly note: string;
  readonly custom: CustomFieldTexts;
  readonly extra: readonly ExtraRow[];
  /** Đã biết trường người lập lưu dùng lại (đã tự thêm vào `extra`): luôn gửi `extraFields`, kể cả rỗng, để server không tự thêm lại. */
  readonly extraExplicit?: boolean;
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
function checkNewQuote(input: NewQuoteInput, fields: readonly CustomFieldDefinition[], duplicate: boolean): NewQuoteCheck {
  const { general, opportunityId, customerId, newOpportunityName } = input;
  if (newOpportunityName !== undefined) {
    if (!customerId) return { ok: false, error: 'Vui lòng chọn khách hàng để tạo dự án.' };
    if (!newOpportunityName.trim()) return { ok: false, error: 'Vui lòng nhập tên dự án bán hàng.' };
    if (duplicate) return { ok: false, error: 'Vui lòng dùng dự án đang mở hoặc nhập tên khác cho dự án mới.' };
  }
  if (!opportunityId && !customerId) return { ok: false, error: 'Vui lòng chọn dự án bán hàng hoặc khách hàng.' };
  const invalid = generalInfoError({ name: general.name, code: general.code, requireCode: false });
  if (invalid) return { ok: false, error: invalid, nameError: invalid };
  // Lập mới chỉ kiểm kiểu; trường bắt buộc kiểm khi lưu thông tin (báo giá chưa có dòng).
  const builtCustom = buildCustomFields(fields, input.custom);
  if (!builtCustom.ok) return { ok: false, error: builtCustom.error };
  const builtExtra = buildExtraFields(input.extra, fields);
  if (!builtExtra.ok) return { ok: false, error: builtExtra.error };
  const problems = input.seller ? sellerErrors(input.seller) : {};
  const firstProblem = Object.values(problems)[0];
  if (firstProblem) return { ok: false, error: firstProblem, sellerErrors: problems };
  return {
    ok: true,
    request: {
      opportunityId: opportunityId || null,
      customerId: opportunityId ? null : customerId,
      ...(newOpportunityName !== undefined ? { newOpportunityName: newOpportunityName.trim() } : {}),
      validUntil: general.validUntil || null,
      note: input.note.trim() || null,
      code: general.code.trim() || null,
      quoteName: general.name.trim(),
      quoteDate: general.quoteDate || null,
      templateId: general.templateId || null,
      quoteTypeId: general.typeId || null,
      customFields: builtCustom.values,
      ...(builtExtra.fields.length || input.extraExplicit ? { extraFields: builtExtra.fields } : {}),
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
  const target = useQuoteTarget(undefined, undefined, fixedOpportunityId);
  const { value, setValue } = target;
  const { opportunityId, customerId } = value;
  const lookups = useQuoteFormLookups();
  const [initialGeneral] = useState(newGeneral);
  const [general, setGeneral] = useState<GeneralState>(initialGeneral);
  // Trường cấu hình sẵn không còn ô nhập trên màn lập mới: giữ rỗng.
  const [custom] = useState<CustomFieldTexts>({});
  const [extra, setExtra] = useState<readonly ExtraRow[]>([]);
  const { saved: savedFields, explicit: extraExplicit } = useNewQuoteSavedFields(false, setExtra);
  const [nameError, setNameError] = useState<string>();
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!draft) return;
    if (!fixedOpportunityId && (draft.customerId !== undefined || draft.opportunityId !== undefined)) {
      setValue({ customerId: draft.customerId ?? '', opportunityId: draft.opportunityId ?? '' });
    }
    setNote((current) => draft.note ?? current);
    setGeneral((current) => ({
      ...current,
      name: draft.quoteName ?? current.name,
      quoteDate: draft.quoteDate ?? current.quoteDate,
      validUntil: draft.validUntil ?? current.validUntil,
    }));
  }, [draft, fixedOpportunityId, setValue]);

  useDefaultTemplate(lookups, setGeneral);

  async function save() {
    const checked = checkNewQuote({ ...value, general, note, custom, extra, extraExplicit }, lookups.fields, target.matches.length > 0);
    if (!checked.ok) {
      setNameError(checked.nameError);
      return setError(checked.error);
    }
    setNameError(undefined);
    setSaving(true);
    setError(undefined);
    try {
      const created = await createQuote(checked.request);
      toast.success(value.newOpportunityName ? `Đã tạo dự án và lập báo giá ${created.code}.` : `Đã lập báo giá ${created.code}.`);
      onCreated(created.id, created.code);
    } catch (cause) {
      target.refreshOnConflict(cause);
      setError(quoteFormErrorMessage(cause, 'Không lập được báo giá.'));
    } finally {
      setSaving(false);
    }
  }

  function openFull() {
    fullScreenHandoff = { ...value, general, note, custom, extra, extraExplicit };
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
        <FormSection title="Báo giá cho" columns={1}>
          <QuoteTargetFields target={target} busy={saving} onEdit={() => setError(undefined)} />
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
        <ExtraFieldsEditor rows={extra} savedFields={savedFields} onChange={setExtra} />
      </FormSection>
    </CrmDialog>
  );
}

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
  const target = useQuoteTarget(handoff, { customerId: queryCustomerId, opportunityId: queryOpportunityId });
  const { value, customers, effectiveCustomerId, opportunity } = target;
  const [general, setGeneral] = useState<GeneralState>(() => handoff?.general ?? newGeneral());
  // Ghi chú không còn ô nhập mặc định (chỉ nhận từ bản nháp của Trợ lý, nếu có).
  const [note] = useState(handoff?.note ?? '');
  const [custom] = useState<CustomFieldTexts>(handoff?.custom ?? {});
  const [extra, setExtra] = useState<readonly ExtraRow[]>(handoff?.extra ?? []);
  const { saved: savedFields, explicit: extraExplicit } = useNewQuoteSavedFields(Boolean(handoff?.extraExplicit), setExtra);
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
    fullScreenHandoff = undefined;
  }, []);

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
    () => ({ ...value, general, note, custom, extra, extraExplicit, seller, priceListId }),
    [value, general, note, custom, extra, extraExplicit, seller, priceListId],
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
      customer: shownCustomer,
      opportunity: opportunity ?? (previewInput.newOpportunityName?.trim() ? { id: '', name: previewInput.newOpportunityName.trim() } : null),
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
    const checked = checkNewQuote(input, lookups.fields, target.matches.length > 0);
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
      toast.success(value.newOpportunityName ? `Đã tạo dự án và lập báo giá ${created.code}.` : `Đã lập báo giá ${created.code}.`);
      if (pickSearch !== undefined) openPickerAfterLoad(created.id, pickSearch);
      onCreated(created.id);
    } catch (cause) {
      target.refreshOnConflict(cause);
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
      <Card title="Thông tin chung" aria-label="Thông tin báo giá">
        {error ? (
          <Callout tone="danger" role="alert">
            {error}
          </Callout>
        ) : null}
        <FormSection title="Báo giá cho" columns={1}>
          <QuoteTargetFields
            target={target}
            busy={saving}
            onEdit={() => {
              setTouched(true);
              setError(undefined);
            }}
          />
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
          <ExtraFieldsEditor rows={extra} savedFields={savedFields} onChange={change(setExtra)} />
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
