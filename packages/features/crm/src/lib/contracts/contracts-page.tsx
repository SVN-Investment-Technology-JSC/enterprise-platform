'use client';

import {
  CRM_LIST_PAGE_SIZE,
  CONTRACT_STATUS_LABELS,
  CONTRACT_TYPE_LABELS,
  defaultContractTitle,
  type ContractDetail,
  type ContractLine,
  type ContractQuotePreview,
  type ContractStatus,
  type ContractSummary,
  type ContractType,
  type QuoteSummary,
  type SaveContractRequest,
} from '@enterprise-platform/contracts-crm';
import { SearchableSelect, VnNumberInput, toast } from '@enterprise-platform/shared-ui';
import { DatePickerInput } from '@enterprise-platform/shared-ui/date-picker';
import { FileSignature, Plus } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { CrmDialog, Field, StatusPill } from '../components/crm-ui';
import { QuickAddCustomer, withCustomer, type CustomerRef } from '../components/quick-add-customer';
import { useDebounced } from '../components/use-debounced';
import { usePagedList } from '../components/use-paged-list';
import { todayLocalIso } from '../components/dates';
import { createContract, errorMessage, getContractQuotePreview, listContracts, listCustomers, listQuotes, updateContract } from '../crm-api';
import { labelOptions, useCrm } from '../crm-context';
import { CONTRACT_STATUS_TONE, formatQuantity } from '../fulfillment.model';
import { formatPercent, parseInputNumber } from '../pricing/pricing.model';
import { formatMoney, personName } from '../sales.model';
import styles from '../sales.module.scss';
import {
  Card,
  ChipGroup,
  DataTable,
  DateCell,
  FilterBar,
  FilterItem,
  FormSection,
  MoneyCell,
  NUMERIC_COLUMN,
  PageHeader,
  PersonChip,
  PersonSelect,
  PrimaryCell,
  SearchInput,
  TextCell,
  toSortParam,
  type DataColumn,
  type SortState,
} from '../ui';
import { daysUntil } from '../orders/fulfillment-steps';
import { MaterialCell, toCanonical } from '../orders/fulfillment-ui';
import local from '../orders/fulfillment.module.scss';

/** Được lập, sửa, xác nhận hợp đồng (`crm.contract.write`). */
export function useCanWriteContract(): boolean {
  const { capabilities } = useCrm();
  return capabilities.isTenantAdmin || capabilities.canWriteContract;
}

type ExpiryFilter = 'all' | 'expiring';

const EXPIRY_OPTIONS = [
  { value: 'all' as const, label: 'Mọi thời hạn' },
  { value: 'expiring' as const, label: 'Sắp hết hạn (30 ngày)' },
];

/** Ô "Hiệu lực đến": không thời hạn ghi rõ; hợp đồng đang hiệu lực sắp hết hạn có dòng "còn n ngày". */
function ValidToCell({ row }: { row: ContractSummary }) {
  if (!row.validTo) return <span className={local.sub}>Không thời hạn</span>;
  const days = row.status === 'ACTIVE' ? daysUntil(row.validTo) : undefined;
  return (
    <span className={local.stack}>
      <DateCell value={row.validTo} overdue={days !== undefined && days < 0} />
      {days !== undefined && days >= 0 && days <= 30 ? <span className={local.danger}>Còn {days} ngày</span> : null}
    </span>
  );
}

/**
 * Danh sách hợp đồng trong phạm vi dữ liệu (T4-15): tìm theo mã, tên hợp đồng, tên khách; lọc loại, trạng thái, người
 * phụ trách, sắp hết hạn trong 30 ngày; sắp xếp mọi cột ở server.
 */
export function ContractsPage({ onOpen }: { onOpen: (id: string) => void }) {
  const { people, currentUserId } = useCrm();
  const canWrite = useCanWriteContract();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [type, setType] = useState('');
  const [ownerUserId, setOwnerUserId] = useState('');
  const [expiry, setExpiry] = useState<ExpiryFilter>('all');
  const [sort, setSort] = useState<SortState>();
  const [pageSize, setPageSize] = useState(CRM_LIST_PAGE_SIZE);
  const [creating, setCreating] = useState(false);
  const q = useDebounced(search.trim(), 350);
  const query = {
    q,
    status: (status || undefined) as ContractStatus | undefined,
    type: (type || undefined) as ContractType | undefined,
    ownerUserId,
    expiringWithinDays: expiry === 'expiring' ? 30 : undefined,
    sort: toSortParam(sort),
  };
  const list = usePagedList(JSON.stringify({ ...query, pageSize }), pageSize, (page) => listContracts({ ...query, includeBranch: true, page, limit: pageSize }));

  const columns = useMemo<DataColumn<ContractSummary>[]>(
    () => [
      // Không có cột mã: tên hợp đồng là ô chính (ô tìm kiếm vẫn tìm theo mã).
      { title: 'Tên hợp đồng', dataIndex: 'title', width: 320, render: (value: string) => <PrimaryCell title={value} /> },
      { title: 'Loại', dataIndex: 'type', width: 170, render: (value: ContractType) => CONTRACT_TYPE_LABELS[value] },
      { title: 'Khách hàng', dataIndex: 'customerName', width: 240, render: (value: string) => <TextCell value={value} /> },
      {
        title: 'Trạng thái',
        dataIndex: 'status',
        width: 130,
        render: (value: ContractStatus) => <StatusPill tone={CONTRACT_STATUS_TONE[value]}>{CONTRACT_STATUS_LABELS[value]}</StatusPill>,
      },
      { title: 'Hiệu lực từ', dataIndex: 'validFrom', width: 120, render: (value: string) => <DateCell value={value} /> },
      { title: 'Hiệu lực đến', dataIndex: 'validTo', width: 140, render: (_: unknown, row) => <ValidToCell row={row} /> },
      { title: 'Giá trị', dataIndex: 'value', width: 150, ...NUMERIC_COLUMN, render: (value: number) => <MoneyCell value={value} /> },
      {
        title: 'Người phụ trách',
        dataIndex: 'ownerUserId',
        width: 190,
        render: (value: string) => <PersonChip name={value ? personName(people, value) : undefined} userId={value} />,
      },
      { title: 'Cập nhật', dataIndex: 'updatedAt', width: 140, render: (value: string) => <DateCell value={value} withTime /> },
    ],
    [people],
  );

  const filtered = Boolean(search || status || type || ownerUserId || expiry !== 'all');
  const resetFilters = () => {
    setSearch('');
    setStatus('');
    setType('');
    setOwnerUserId('');
    setExpiry('all');
  };
  const createButton = canWrite ? (
    <button type="button" className={styles.buttonPrimary} onClick={() => setCreating(true)}>
      <Plus size={15} /> Lập hợp đồng
    </button>
  ) : null;

  return (
    <div className={styles.page}>
      <PageHeader
        title="Hợp đồng"
        count={list.loading && !list.items.length ? undefined : list.total}
        description="Hợp đồng mua bán, khung, nguyên tắc trong phạm vi bạn được xem. Bấm một dòng để mở hợp đồng."
        actions={createButton}
      />
      <Card flush aria-label="Danh sách hợp đồng">
        <FilterBar active={filtered} onReset={resetFilters}>
          <SearchInput value={search} onChange={setSearch} placeholder="Tìm theo mã, tên hợp đồng, tên khách…" aria-label="Tìm hợp đồng" />
          <FilterItem>
            <SearchableSelect options={labelOptions(CONTRACT_TYPE_LABELS)} value={type} placeholder="Mọi loại" clearable onChange={setType} />
          </FilterItem>
          <FilterItem>
            <SearchableSelect options={labelOptions(CONTRACT_STATUS_LABELS)} value={status} placeholder="Mọi trạng thái" clearable onChange={setStatus} />
          </FilterItem>
          <FilterItem wide>
            <PersonSelect people={people} currentUserId={currentUserId} value={ownerUserId} placeholder="Mọi người phụ trách" onChange={setOwnerUserId} />
          </FilterItem>
          <ChipGroup aria-label="Thời hạn" options={EXPIRY_OPTIONS} value={expiry} onChange={setExpiry} />
        </FilterBar>
        <DataTable<ContractSummary>
          tableId="crm.contracts"
          aria-label="Bảng hợp đồng"
          rowKey="id"
          columns={columns}
          rows={list.items}
          loading={list.loading}
          error={list.error}
          onRetry={list.reload}
          sort={sort}
          onSortChange={setSort}
          onRowClick={(row) => onOpen(row.id)}
          noun="hợp đồng"
          empty={
            filtered
              ? {
                  title: 'Không có hợp đồng phù hợp bộ lọc',
                  description: 'Thử bỏ bớt điều kiện lọc hoặc tìm bằng từ khác.',
                  action: (
                    <button type="button" className={styles.buttonGhost} onClick={resetFilters}>
                      Xoá bộ lọc
                    </button>
                  ),
                }
              : {
                  title: 'Chưa có hợp đồng nào',
                  description: canWrite ? 'Lập hợp đồng mới, hoặc lập từ một báo giá khách đã chấp nhận.' : undefined,
                  icon: <FileSignature size={22} />,
                  action: createButton ?? undefined,
                }
          }
          pagination={{ page: list.page, total: list.total, pageSize, onChange: list.goTo, onPageSizeChange: setPageSize }}
        />
      </Card>
      {creating ? (
        <ContractFormDialog
          onClose={() => setCreating(false)}
          onSaved={(detail) => {
            setCreating(false);
            onOpen(detail.id);
          }}
        />
      ) : null}
    </div>
  );
}

/** Dòng hợp đồng sẽ lấy từ báo giá (chỉ xem): mặt hàng, số lượng đã báo, giá, VAT. */
const QUOTE_LINE_COLUMNS: DataColumn<ContractLine>[] = [
  { title: '#', dataIndex: 'lineNo', width: 56, ...NUMERIC_COLUMN },
  {
    title: 'Mặt hàng',
    key: 'material',
    width: 260,
    sortValue: (row) => row.materialName,
    render: (_: unknown, row) => <MaterialCell code={row.materialCode} name={row.materialName} kind={row.materialKind} />,
  },
  {
    title: 'Số lượng',
    dataIndex: 'quantity',
    width: 120,
    ...NUMERIC_COLUMN,
    render: (_: unknown, row) => (row.quantity === null ? <TextCell value={null} /> : `${formatQuantity(row.quantity)} ${row.unit}`),
  },
  { title: 'Đơn giá', dataIndex: 'unitPrice', width: 140, ...NUMERIC_COLUMN, render: (value: number) => <MoneyCell value={value} /> },
  { title: 'VAT', dataIndex: 'vatRate', width: 80, ...NUMERIC_COLUMN, render: (value: number) => formatPercent(value) },
  { title: 'Thành tiền', dataIndex: 'lineAmount', width: 150, ...NUMERIC_COLUMN, render: (value: number | null) => <MoneyCell value={value} /> },
];

interface ContractFormValues {
  readonly type: string;
  readonly customerId: string;
  readonly title: string;
  readonly signedDate: string;
  readonly validFrom: string;
  readonly validTo: string;
  readonly value: string;
  readonly warrantyMonths: string;
  readonly ownerUserId: string;
  readonly note: string;
  readonly quoteId: string;
}

type FieldErrors = Partial<Record<'customerId' | 'title' | 'validFrom' | 'validTo' | 'value', string>>;

/**
 * Lập hợp đồng (phần đầu; dòng giá khung, đợt thanh toán thêm ở màn chi tiết) hoặc sửa phần đầu hợp đồng Nháp, trong
 * ngăn kéo bên phải. Khi lập mới: ngày ký và hiệu lực từ điền sẵn hôm nay; có thể gắn một báo giá khách đã chấp nhận:
 * dòng hàng lấy đúng theo báo giá (xem trước ngay trong form), giá trị bỏ trống thì lấy tổng báo giá. Hợp đồng không
 * có kho: giữ hàng là việc của đơn bán.
 */
export function ContractFormDialog({
  contract,
  draft,
  onClose,
  onSaved,
}: {
  contract?: ContractDetail;
  /** Giá trị điền sẵn khi lập mới (ví dụ từ kết quả trúng thầu). */
  draft?: Pick<SaveContractRequest, 'type' | 'customerId' | 'title' | 'value' | 'validFrom' | 'ownerUserId'>;
  onClose: () => void;
  onSaved: (detail: ContractDetail) => void;
}) {
  const { people, currentUserId } = useCrm();
  const [customers, setCustomers] = useState<readonly CustomerRef[]>([]);
  const [initial] = useState<ContractFormValues>(() => {
    // Lập mới: ngày chứng từ là hôm nay, sửa lại sau nếu cần. Sửa hợp đồng: giữ đúng ngày đã lưu.
    const today = todayLocalIso();
    return {
      type: contract?.type ?? draft?.type ?? 'SALE',
      customerId: contract?.customerId ?? draft?.customerId ?? '',
      title: contract?.title ?? draft?.title ?? '',
      // Ngày ký là ngày ký thật, chưa biết lúc lập nháp: để trống, hỏi lại khi xác nhận hợp đồng (mặc định hôm nay).
      signedDate: contract?.signedDate ?? '',
      validFrom: contract?.validFrom ?? (draft?.validFrom || today),
      validTo: contract?.validTo ?? '',
      value: contract ? toCanonical(contract.value) : toCanonical(draft?.value),
      warrantyMonths: toCanonical(contract?.warrantyMonths),
      ownerUserId: contract?.ownerUserId ?? draft?.ownerUserId ?? '',
      note: contract?.note ?? '',
      quoteId: '',
    };
  });
  const [type, setType] = useState(initial.type);
  const [customerId, setCustomerId] = useState(initial.customerId);
  const [title, setTitle] = useState(initial.title);
  const [signedDate, setSignedDate] = useState(initial.signedDate);
  const [validFrom, setValidFrom] = useState(initial.validFrom);
  const [validTo, setValidTo] = useState(initial.validTo);
  const [value, setValue] = useState(initial.value);
  const [warrantyMonths, setWarrantyMonths] = useState(initial.warrantyMonths);
  const [ownerUserId, setOwnerUserId] = useState(initial.ownerUserId);
  const [note, setNote] = useState(initial.note);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  // Báo giá gắn khi lập mới (không bắt buộc); sửa hợp đồng không gắn được báo giá.
  const [quoteId, setQuoteId] = useState('');
  const [quotePreview, setQuotePreview] = useState<ContractQuotePreview>();
  const [quoteSearch, setQuoteSearch] = useState('');
  const [quoteResults, setQuoteResults] = useState<readonly QuoteSummary[]>([]);
  const [quoteLoading, setQuoteLoading] = useState(false);
  const quoteQuery = useDebounced(quoteSearch.trim(), 300);
  /** Báo giá vừa chọn sau cùng: kết quả xem trước của lần chọn cũ về muộn thì bỏ. */
  const pickedQuote = useRef('');

  const current: ContractFormValues = { type, customerId, title, signedDate, validFrom, validTo, value, warrantyMonths, ownerUserId, note, quoteId };
  const dirty = JSON.stringify(current) !== JSON.stringify(initial);
  const clearFieldError = (key: keyof FieldErrors) => setFieldErrors((errors) => (errors[key] ? { ...errors, [key]: undefined } : errors));
  const fromQuote = Boolean(contract?.quoteId);

  useEffect(() => {
    listCustomers({ limit: 100 })
      .then((page) => setCustomers(page.items))
      .catch(() => undefined);
  }, []);

  // Tìm ở máy chủ: chỉ báo giá gắn được (khách đã chấp nhận, chưa chuyển hay gắn hợp đồng), theo khách đang chọn.
  useEffect(() => {
    if (contract) return;
    let alive = true;
    setQuoteLoading(true);
    listQuotes({ contractLinkable: true, customerId: customerId || undefined, q: quoteQuery || undefined, limit: 20 })
      .then((page) => alive && setQuoteResults(page.items))
      .catch(() => alive && setQuoteResults([]))
      .finally(() => alive && setQuoteLoading(false));
    return () => {
      alive = false;
    };
  }, [contract, customerId, quoteQuery]);

  const customerOptions = useMemo(() => {
    const options = customers.map((item) => ({ value: item.id, label: item.name, badge: item.code }));
    if (contract && !options.some((option) => option.value === contract.customerId)) {
      options.unshift({ value: contract.customerId, label: contract.customerName, badge: contract.customerCode });
    }
    if (quotePreview && !options.some((option) => option.value === quotePreview.customerId)) {
      options.unshift({ value: quotePreview.customerId, label: quotePreview.customerName, badge: quotePreview.customerCode });
    }
    return options;
  }, [customers, contract, quotePreview]);

  const quoteOptions = useMemo(() => {
    const options = quoteResults.map((item) => ({
      value: item.id,
      label: item.quoteName || `Báo giá ${item.code}`,
      badge: item.code,
      description: `${item.customerName} - ${formatMoney(item.totalAmount)}`,
    }));
    if (quotePreview && !options.some((option) => option.value === quotePreview.quoteId)) {
      options.unshift({
        value: quotePreview.quoteId,
        label: quotePreview.quoteName || `Báo giá ${quotePreview.quoteCode}`,
        badge: quotePreview.quoteCode,
        description: `${quotePreview.customerName} - ${formatMoney(quotePreview.totalAmount)}`,
      });
    }
    return options;
  }, [quoteResults, quotePreview]);

  /** Chọn báo giá: đọc dòng sẽ gắn; chưa chọn khách thì lấy khách của báo giá, chưa có tên thì đặt tên theo báo giá. */
  async function chooseQuote(next: string) {
    pickedQuote.current = next;
    setQuoteId(next);
    // Bỏ chọn: bỏ gắn báo giá; hợp đồng lập không có dòng như trước.
    if (!next) return setQuotePreview(undefined);
    setError(undefined);
    try {
      const preview = await getContractQuotePreview(next);
      if (pickedQuote.current !== next) return;
      setQuotePreview(preview);
      if (!customerId) {
        setCustomerId(preview.customerId);
        clearFieldError('customerId');
      }
      if (!title.trim()) {
        setTitle(defaultContractTitle({ quoteName: preview.quoteName, customerName: preview.customerName, quoteCode: preview.quoteCode }));
        clearFieldError('title');
      }
    } catch (cause) {
      if (pickedQuote.current !== next) return;
      pickedQuote.current = '';
      setQuoteId('');
      setQuotePreview(undefined);
      setError(errorMessage(cause, 'Không đọc được báo giá.'));
    }
  }

  function chooseCustomer(next: string) {
    setCustomerId(next);
    clearFieldError('customerId');
    // Báo giá phải cùng khách với hợp đồng: đổi sang khách khác thì bỏ gắn báo giá.
    if (quoteId && quotePreview && next !== quotePreview.customerId) {
      pickedQuote.current = '';
      setQuoteId('');
      setQuotePreview(undefined);
    }
  }

  async function save() {
    const amount = value.trim() ? parseInputNumber(value) : null;
    const warranty = warrantyMonths.trim() ? parseInputNumber(warrantyMonths) : null;
    const errors: FieldErrors = {
      customerId: customerId ? undefined : 'Vui lòng chọn khách hàng.',
      title: title.trim() ? undefined : 'Vui lòng nhập tên hợp đồng.',
      validFrom: validFrom ? undefined : 'Vui lòng nhập ngày bắt đầu hiệu lực.',
      validTo: validFrom && validTo && validTo < validFrom ? 'Ngày kết thúc phải sau ngày bắt đầu hiệu lực.' : undefined,
      value: amount === undefined || (amount !== null && amount < 0) ? 'Giá trị hợp đồng không hợp lệ.' : undefined,
    };
    setFieldErrors(errors);
    if (warranty === undefined) {
      setError('Số tháng bảo hành không hợp lệ.');
      return;
    }
    if (Object.values(errors).some(Boolean) || amount === undefined) {
      setError(undefined);
      return;
    }
    // Không gửi kho: hợp đồng không giữ hàng (sửa hợp đồng cũ thì máy chủ giữ nguyên kho đã lưu).
    const body: SaveContractRequest = {
      type: type as ContractType,
      customerId,
      title: title.trim(),
      signedDate: signedDate || null,
      validFrom,
      validTo: validTo || null,
      value: amount,
      warrantyMonths: warranty,
      ownerUserId: ownerUserId || null,
      note: note.trim() || null,
      // Chỉ khi lập mới; dòng do máy chủ lấy từ phiên bản khách chấp nhận.
      ...(contract ? {} : { quoteId: quoteId || null }),
    };
    setSaving(true);
    setError(undefined);
    try {
      const saved = contract ? await updateContract(contract.id, { ...body, revision: contract.revision }) : await createContract(body);
      toast.success(contract ? 'Đã lưu hợp đồng.' : `Đã lập hợp đồng ${saved.code}.`);
      onSaved(saved);
    } catch (cause) {
      setError(errorMessage(cause, 'Không lưu được hợp đồng.'));
    } finally {
      setSaving(false);
    }
  }

  const valueHint = quotePreview
    ? `Bỏ trống: lấy tổng báo giá ${formatMoney(quotePreview.totalAmount)}`
    : fromQuote
      ? 'Giá trị đã gồm VAT'
      : 'Bỏ trống: cộng thành tiền gồm VAT của các dòng có số lượng';

  return (
    <CrmDialog
      open
      drawer
      wide
      title={contract ? 'Sửa thông tin hợp đồng' : 'Lập hợp đồng'}
      subtitle={contract ? `${contract.code} · ${contract.title}` : 'Mặt hàng, giá khung và đợt thanh toán nhập ở màn chi tiết sau khi lập.'}
      submitLabel={contract ? 'Lưu' : 'Lập hợp đồng'}
      submitting={saving}
      dirty={dirty}
      error={error}
      footerStart="Các trường có * là bắt buộc"
      onClose={onClose}
      onSubmit={() => void save()}
    >
      <FormSection title="Thông tin chung">
        <Field label="Tên hợp đồng" required wide error={fieldErrors.title}>
          <input
            className={styles.input}
            maxLength={300}
            value={title}
            placeholder={contract ? undefined : 'Chọn báo giá để đặt tên theo báo giá'}
            onChange={(event) => {
              setTitle(event.target.value);
              clearFieldError('title');
            }}
          />
        </Field>
        <Field label="Loại hợp đồng" required>
          <SearchableSelect options={labelOptions(CONTRACT_TYPE_LABELS)} value={type} onChange={(next) => setType(next || 'SALE')} />
        </Field>
        <Field label="Người phụ trách">
          <PersonSelect people={people} currentUserId={currentUserId} value={ownerUserId} placeholder="Chính bạn" onChange={setOwnerUserId} aria-label="Người phụ trách" />
        </Field>
      </FormSection>
      <FormSection
        title="Khách hàng & báo giá"
        hint={contract ? (fromQuote ? `Lập từ báo giá ${contract.quoteName || contract.quoteCode}: mặt hàng theo báo giá đã chốt.` : undefined) : 'Gắn báo giá khách đã chấp nhận để lấy đúng mặt hàng và giá đã báo.'}
      >
        <Field label="Khách hàng" required wide={Boolean(contract)} error={fieldErrors.customerId}>
          <QuickAddCustomer
            onChosen={(created) => {
              setCustomers((current) => withCustomer(current, created));
              chooseCustomer(created.id);
            }}
          >
            <SearchableSelect options={customerOptions} value={customerId} placeholder="Chọn khách hàng" onChange={chooseCustomer} />
          </QuickAddCustomer>
        </Field>
        {contract ? null : (
          <Field label="Báo giá" hint="Không bắt buộc. Chỉ hiện báo giá khách đã chấp nhận, chưa chuyển đơn hay gắn hợp đồng.">
            <SearchableSelect
              options={quoteOptions}
              value={quoteId}
              placeholder="Không gắn báo giá"
              searchPlaceholder="Tìm theo mã báo giá, tên khách…"
              emptyText={quoteLoading ? 'Đang tìm…' : customerId ? 'Khách này chưa có báo giá đã chấp nhận nào gắn được.' : 'Không có báo giá đã chấp nhận nào gắn được.'}
              clearable
              onSearchChange={setQuoteSearch}
              onChange={(next) => void chooseQuote(next)}
            />
          </Field>
        )}
      </FormSection>
      {quotePreview ? (
        <section aria-label="Dòng hàng từ báo giá">
          <FormSection
            title={`Mặt hàng từ báo giá ${quotePreview.quoteName || quotePreview.quoteCode}`}
            hint={`${quotePreview.lines.length} dòng của phiên bản ${quotePreview.versionNo} (dòng trùng mặt hàng cùng giá được gộp), tổng ${formatMoney(quotePreview.totalAmount)}. Hợp đồng giữ đúng các dòng này.`}
            columns={1}
          >
            <div className={local.formTable}>
              <DataTable<ContractLine>
                tableId="crm.contracts.form.quote-lines"
                aria-label="Bảng dòng từ báo giá"
                rowKey="id"
                columns={QUOTE_LINE_COLUMNS}
                rows={quotePreview.lines}
                clientSort
                noun="dòng"
                empty={{ title: 'Báo giá không có dòng hàng' }}
              />
            </div>
          </FormSection>
        </section>
      ) : null}
      <FormSection title="Hiệu lực & giá trị">
        <Field label="Ngày ký" hint="Để trống nếu chưa ký; hỏi lại khi xác nhận hợp đồng">
          <DatePickerInput value={signedDate || undefined} onChange={setSignedDate} height={38} aria-label="Ngày ký" />
        </Field>
        <Field label="Giá trị hợp đồng (VND, gồm VAT)" error={fieldErrors.value} hint={valueHint}>
          <VnNumberInput
            className={styles.input}
            maxDecimals={0}
            value={value}
            placeholder="0"
            aria-label="Giá trị hợp đồng"
            onChange={(next) => {
              setValue(next);
              clearFieldError('value');
            }}
          />
        </Field>
        <Field label="Hiệu lực từ" required error={fieldErrors.validFrom}>
          <DatePickerInput
            value={validFrom || undefined}
            onChange={(next) => {
              setValidFrom(next);
              clearFieldError('validFrom');
              clearFieldError('validTo');
            }}
            height={38}
            aria-label="Hiệu lực từ"
          />
        </Field>
        <Field label="Hiệu lực đến" hint="Bỏ trống: không thời hạn" error={fieldErrors.validTo}>
          <DatePickerInput
            value={validTo || undefined}
            min={validFrom || undefined}
            onChange={(next) => {
              setValidTo(next);
              clearFieldError('validTo');
            }}
            height={38}
            aria-label="Hiệu lực đến"
          />
        </Field>
      </FormSection>
      <FormSection title="Điều khoản" hint="Đợt thanh toán nhập ở tab Đợt thanh toán của hợp đồng; không có đợt thì công nợ ghi theo từng đơn xuất kho.">
        <Field label="Bảo hành (tháng)" hint="Bỏ trống: theo hạn bảo hành của mặt hàng">
          <VnNumberInput className={styles.input} maxDecimals={0} value={warrantyMonths} aria-label="Bảo hành (tháng)" onChange={setWarrantyMonths} />
        </Field>
        <Field label="Ghi chú" wide>
          <textarea className={styles.textarea} rows={3} maxLength={4000} value={note} onChange={(event) => setNote(event.target.value)} />
        </Field>
      </FormSection>
    </CrmDialog>
  );
}
