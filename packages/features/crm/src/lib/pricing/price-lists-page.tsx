'use client';

import {
  PRICE_LIST_RATIO_DEFAULT,
  PRICE_MODE_LABELS,
  PRICING_STATUS_LABELS,
  PRICING_STATUSES,
  type PriceListDetail,
  type PriceListItem,
  type PriceListSummary,
  type PriceMode,
  type PricingStatus,
  type SavePriceListRequest,
} from '@enterprise-platform/contracts-crm';
import { toast, VnNumberInput } from '@enterprise-platform/shared-ui';
import { DatePickerInput } from '@enterprise-platform/shared-ui/date-picker';
import { ClipboardPaste, Pencil, Percent, Plus, Tag, Tags, Trash2, Undo2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CrmDialog, Field, StatusPill } from '../components/crm-ui';
import {
  clearManualPrice,
  clearPriceListVatRate,
  createPriceList,
  deletePriceList,
  deletePriceListItem,
  errorMessage,
  getPriceList,
  listPriceLists,
  updatePriceList,
  upsertPriceListItems,
  type CrmApiError,
} from '../crm-api';
import { useCrm } from '../crm-context';
import { todayLocalIso } from '../components/dates';
import styles from '../sales.module.scss';
import {
  actionsColumn,
  Callout,
  Card,
  ChipGroup,
  CodeCell,
  DataTable,
  FieldGroup,
  FilterBar,
  FormSection,
  IconAction,
  NUMERIC_COLUMN,
  NumberCell,
  PageHeader,
  PrimaryCell,
  SearchInput,
  sortRows,
  type DataColumn,
  type SortState,
} from '../ui';
import { AddPriceItemsDialog, EditPriceItemDialog, ManualPriceDialog, VatRateDialog } from './price-list-item-dialogs';
import { usePriceListsChanged } from './price-list-sync-banner';
import local from './pricing.module.scss';
import {
  formatPercent,
  parseInputNumber,
  parsePastedItems,
  parseRatioPercent,
  priceListTypeLabel,
  priceText,
  sortPriceLists,
  validityLabel,
} from './pricing.model';

/** Lời nhắc khi chưa có bảng giá mặc định (nút "Thêm bảng giá" khoá). */
export const NO_DEFAULT_LIST_HINT = 'Chưa có bảng giá mặc định. Bấm "Đồng bộ" ở thông báo trên cùng để tạo từ danh mục Kho, rồi mới thêm bảng giá.';
/** Nhãn cạnh thuế suất của dòng nhập thuế suất tay (bảng theo tỷ lệ). */
export const VAT_MANUAL_TAG = 'Thuế suất tay';
/** Hỏi lại khi đổi tỷ lệ của bảng theo tỷ lệ. */
export const RATIO_CHANGE_CONFIRM = 'Giá theo tỷ lệ sẽ được tính lại; giá tay giữ nguyên.';

const TYPE_TONE: Readonly<Record<PriceListSummary['listType'], 'info' | 'success' | 'neutral'>> = { DEFAULT: 'info', DERIVED: 'success', MANUAL: 'neutral' };

/**
 * Bảng giá (PRC-01). Bảng mặc định (một bảng) lấy mặt hàng, đơn vị, giá, thuế suất từ Kho qua "Đồng bộ", không sửa trong
 * CRM. Bảng mới luôn theo tỷ lệ của bảng mặc định, từng dòng nhập được giá tay và thuế suất tay. Bảng tự nhập cũ giữ thao
 * tác như trước (thêm, sửa, xoá dòng, dán từ bảng tính). Chỉ quản trị bán hàng có nút ghi; server kiểm `crm.manage` cho mọi
 * thao tác ghi. Bấm một bảng để xem dòng giá ngay bên dưới.
 */
export function PriceListsPage() {
  const { capabilities } = useCrm();
  const canManage = capabilities.isTenantAdmin || capabilities.canManage;
  const [lists, setLists] = useState<PriceListSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string>();
  const [selectedId, setSelectedId] = useState<string>();
  const [editing, setEditing] = useState<PriceListSummary | 'new' | null>(null);
  /** Tăng sau khi đồng bộ Kho để dòng giá đang mở tải lại. */
  const [itemsVersion, setItemsVersion] = useState(0);
  const itemsRef = useRef<HTMLDivElement>(null);

  const reload = useCallback(() => {
    setLoading(true);
    listPriceLists()
      .then((next) => {
        setLists(sortPriceLists(next));
        setError(undefined);
        setLoaded(true);
      })
      .catch((cause) => setError(errorMessage(cause, 'Không tải được bảng giá.')))
      .finally(() => setLoading(false));
  }, []);

  useEffect(reload, [reload]);
  usePriceListsChanged(() => {
    reload();
    setItemsVersion((value) => value + 1);
  });

  const hasDefault = lists.some((list) => list.listType === 'DEFAULT');
  const addDisabled = loaded && !hasDefault;

  const select = (id: string) => {
    setSelectedId(id);
    window.setTimeout(() => itemsRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' }), 60);
  };

  const columns = useMemo<DataColumn<PriceListSummary>[]>(() => {
    const base: DataColumn<PriceListSummary>[] = [
      { title: 'Mã', dataIndex: 'code', width: 140, render: (value: string) => <CodeCell value={value} /> },
      { title: 'Tên bảng giá', dataIndex: 'name', width: 260, render: (value: string, row) => <PrimaryCell title={value} sub={row.note ?? undefined} /> },
      {
        title: 'Loại',
        key: 'type',
        width: 170,
        sortValue: (row) => priceListTypeLabel(row),
        render: (_: unknown, row) => <StatusPill tone={TYPE_TONE[row.listType]}>{priceListTypeLabel(row)}</StatusPill>,
      },
      { title: 'Hiệu lực', key: 'validity', width: 200, sortValue: (row) => row.validFrom, render: (_: unknown, row) => validityLabel(row.validFrom, row.validTo) },
      {
        title: 'Trạng thái',
        dataIndex: 'status',
        width: 150,
        sortValue: (row) => PRICING_STATUS_LABELS[row.status],
        render: (value: PricingStatus) => <StatusPill tone={value === 'ACTIVE' ? 'success' : 'neutral'}>{PRICING_STATUS_LABELS[value]}</StatusPill>,
      },
      { title: 'Số dòng', dataIndex: 'itemCount', width: 100, ...NUMERIC_COLUMN, render: (value: number) => <NumberCell value={value} /> },
      {
        title: 'Đang dùng',
        dataIndex: 'usageCount',
        width: 150,
        ...NUMERIC_COLUMN,
        render: (value: number) => (value ? `${value.toLocaleString('vi-VN')} báo giá, đơn` : <span className={styles.muted}>Chưa dùng</span>),
      },
    ];
    if (!canManage) return base;
    return [
      ...base,
      actionsColumn<PriceListSummary>(
        (row) =>
          row.listType === 'DEFAULT' ? null : (
            <>
              <IconAction label={`Sửa bảng giá ${row.code}`} icon={<Pencil size={15} />} onClick={() => setEditing(row)} />
              <IconAction
                label={`Xoá bảng giá ${row.code}`}
                icon={<Trash2 size={15} />}
                danger
                confirm={{
                  title: 'Xoá bảng giá?',
                  description: row.usageCount
                    ? 'Bảng giá đang được báo giá hoặc đơn bán dùng nên sẽ không xoá được; hãy chuyển "Ngừng áp dụng".'
                    : 'Mọi dòng giá của bảng cũng bị xoá. Không hoàn tác được.',
                  okText: 'Xoá',
                  onConfirm: async () => {
                    try {
                      await deletePriceList(row.id);
                      toast.success('Đã xoá bảng giá.');
                      if (selectedId === row.id) setSelectedId(undefined);
                      reload();
                    } catch (cause) {
                      toast.error(errorMessage(cause, 'Không xoá được bảng giá.'));
                    }
                  },
                }}
              />
            </>
          ),
        84,
      ),
    ];
  }, [canManage, reload, selectedId]);

  return (
    <>
      <PageHeader
        title="Bảng giá"
        count={loaded ? lists.length : undefined}
        description="Bảng mặc định đồng bộ từ Kho; bảng khác tính theo tỷ lệ của bảng mặc định. Bấm một bảng để xem dòng giá."
        actions={
          canManage ? (
            <button
              type="button"
              className={styles.buttonPrimary}
              disabled={addDisabled}
              title={addDisabled ? NO_DEFAULT_LIST_HINT : undefined}
              aria-describedby={addDisabled ? 'price-list-add-hint' : undefined}
              onClick={() => setEditing('new')}
            >
              <Plus size={15} /> Thêm bảng giá
            </button>
          ) : null
        }
      />
      {canManage && addDisabled ? (
        <div id="price-list-add-hint" role="note">
          <Callout tone="warning">{NO_DEFAULT_LIST_HINT}</Callout>
        </div>
      ) : null}
      <Card flush aria-label="Bảng giá">
        <DataTable<PriceListSummary>
          tableId="crm.settings.price-lists"
          aria-label="Danh sách bảng giá"
          rowKey="id"
          columns={columns}
          rows={lists}
          loading={loading}
          error={error}
          onRetry={reload}
          clientSort
          noun="bảng giá"
          activeRowKey={selectedId}
          onRowClick={(row) => select(row.id)}
          empty={{ title: 'Chưa có bảng giá nào', description: canManage ? 'Đồng bộ bảng giá mặc định từ Kho để bắt đầu.' : undefined, icon: <Tags size={22} /> }}
        />
      </Card>
      <div ref={itemsRef}>
        {selectedId ? <PriceListItems key={`${selectedId}:${itemsVersion}`} priceListId={selectedId} canManage={canManage} onChanged={reload} /> : null}
      </div>
      {editing ? (
        <PriceListDialog
          list={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(null)}
          onSaved={(saved) => {
            setEditing(null);
            setSelectedId(saved.id);
            setItemsVersion((value) => value + 1);
            reload();
          }}
        />
      ) : null}
    </>
  );
}

/** Mã lỗi trùng mã bảng giá (409): hiện tại ô mã. */
const CODE_EXISTS = 'PRICE_LIST_CODE_EXISTS';

type DialogField = 'code' | 'name' | 'ratio' | 'validFrom' | 'validTo';

/**
 * Tạo, sửa bảng giá. Tạo mới luôn là bảng theo tỷ lệ (cần có bảng mặc định); sửa tỷ lệ của bảng theo tỷ lệ thì hỏi lại
 * vì các dòng theo tỷ lệ được tính lại. Bảng tự nhập cũ không có ô tỷ lệ.
 */
export function PriceListDialog({
  list,
  onClose,
  onSaved,
}: {
  list?: PriceListSummary;
  onClose: () => void;
  onSaved: (saved: PriceListDetail) => void;
}) {
  const showRatio = !list || list.listType === 'DERIVED';
  const initial = useRef({
    code: list?.code ?? '',
    name: list?.name ?? '',
    ratio: String(list?.ratioPercent ?? PRICE_LIST_RATIO_DEFAULT),
    // Lập mới: hiệu lực từ hôm nay (sửa lại nếu cần); sửa bảng giá thì giữ ngày đã lưu.
    validFrom: list?.validFrom ?? todayLocalIso(),
    validTo: list?.validTo ?? '',
    status: list?.status ?? 'ACTIVE',
    note: list?.note ?? '',
  }).current;
  const [code, setCode] = useState(initial.code);
  const [name, setName] = useState(initial.name);
  const [ratio, setRatio] = useState(initial.ratio);
  const [validFrom, setValidFrom] = useState(initial.validFrom);
  const [validTo, setValidTo] = useState(initial.validTo);
  const [status, setStatus] = useState<PricingStatus>(initial.status);
  const [note, setNote] = useState(initial.note);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>();
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<DialogField, string>>>({});
  const [confirming, setConfirming] = useState<SavePriceListRequest | null>(null);
  const dirty =
    code !== initial.code ||
    name !== initial.name ||
    ratio !== initial.ratio ||
    validFrom !== initial.validFrom ||
    validTo !== initial.validTo ||
    status !== initial.status ||
    note !== initial.note;

  function validate(): SavePriceListRequest | undefined {
    const errors: Partial<Record<DialogField, string>> = {};
    if (!code.trim()) errors.code = 'Vui lòng nhập mã bảng giá.';
    if (!name.trim()) errors.name = 'Vui lòng nhập tên bảng giá.';
    if (!validFrom) errors.validFrom = 'Vui lòng chọn ngày bắt đầu hiệu lực.';
    if (validFrom && validTo && validTo < validFrom) errors.validTo = 'Ngày kết thúc phải từ ngày bắt đầu trở đi.';
    let ratioPercent: number | undefined;
    if (showRatio) {
      const parsed = parseRatioPercent(ratio, parseInputNumber);
      if (parsed.ok) ratioPercent = parsed.value;
      else errors.ratio = parsed.error;
    }
    setFieldErrors(errors);
    if (Object.keys(errors).length) return undefined;
    return {
      code: code.trim(),
      name: name.trim(),
      ...(showRatio ? { ratioPercent } : {}),
      validFrom,
      validTo: validTo || null,
      status,
      note: note.trim() || null,
    };
  }

  async function save(body: SavePriceListRequest) {
    setSubmitting(true);
    setError(undefined);
    try {
      const saved = list ? await updatePriceList(list.id, body) : await createPriceList(body);
      toast.success('Đã lưu bảng giá.');
      onSaved(saved);
    } catch (cause) {
      if ((cause as CrmApiError | undefined)?.code === CODE_EXISTS) {
        setFieldErrors((current) => ({ ...current, code: errorMessage(cause, 'Mã bảng giá đã có.') }));
      } else {
        setError(errorMessage(cause, 'Không lưu được bảng giá.'));
      }
      setSubmitting(false);
    }
  }

  function submit() {
    const body = validate();
    if (!body) return;
    const ratioChanged = list?.listType === 'DERIVED' && body.ratioPercent !== list.ratioPercent;
    if (ratioChanged) return setConfirming(body);
    void save(body);
  }

  return (
    <>
      <CrmDialog
        open
        wide
        title={list ? 'Sửa bảng giá' : 'Thêm bảng giá'}
        subtitle={list ? `Loại: ${priceListTypeLabel(list)}` : 'Bảng mới tính giá theo tỷ lệ của bảng giá mặc định.'}
        dirty={dirty}
        submitting={submitting}
        error={error}
        onClose={onClose}
        onSubmit={submit}
      >
        <FormSection title="Thông tin">
          <Field label="Mã bảng giá" required error={fieldErrors.code} hint="Chữ không dấu, số, dấu chấm, gạch ngang">
            <input
              className={styles.input}
              value={code}
              maxLength={50}
              aria-invalid={fieldErrors.code ? true : undefined}
              onChange={(event) => setCode(event.target.value)}
            />
          </Field>
          <Field label="Tên bảng giá" required error={fieldErrors.name}>
            <input
              className={styles.input}
              value={name}
              maxLength={200}
              aria-invalid={fieldErrors.name ? true : undefined}
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
          {showRatio ? (
            <Field label="Tỷ lệ giá so với bảng mặc định (%)" required error={fieldErrors.ratio} hint="100 là bằng giá mặc định; 105 là cao hơn 5%">
              <VnNumberInput className={styles.input} maxDecimals={2} value={ratio} aria-invalid={fieldErrors.ratio ? true : undefined} onChange={setRatio} />
            </Field>
          ) : null}
          <FieldGroup label="Trạng thái" required>
            <ChipGroup<PricingStatus>
              aria-label="Trạng thái bảng giá"
              options={PRICING_STATUSES.map((value) => ({ value, label: PRICING_STATUS_LABELS[value] }))}
              value={status}
              onChange={setStatus}
            />
          </FieldGroup>
        </FormSection>
        <FormSection title="Hiệu lực">
          <Field label="Hiệu lực từ ngày" required error={fieldErrors.validFrom}>
            <DatePickerInput value={validFrom || undefined} onChange={setValidFrom} height={38} aria-label="Hiệu lực từ ngày" />
          </Field>
          <Field label="Đến ngày" error={fieldErrors.validTo} hint="Bỏ trống là không hết hạn">
            <DatePickerInput value={validTo || undefined} onChange={setValidTo} min={validFrom || undefined} height={38} aria-label="Hiệu lực đến ngày" />
          </Field>
          <Field label="Ghi chú" wide>
            <textarea className={styles.textarea} rows={2} value={note} maxLength={1000} onChange={(event) => setNote(event.target.value)} />
          </Field>
        </FormSection>
      </CrmDialog>
      {confirming ? (
        <CrmDialog
          open
          title="Đổi tỷ lệ bảng giá?"
          submitLabel="Đồng ý"
          submitting={submitting}
          onClose={() => setConfirming(null)}
          onSubmit={() => {
            const body = confirming;
            setConfirming(null);
            void save(body);
          }}
        >
          <p className={styles.muted}>{RATIO_CHANGE_CONFIRM}</p>
        </CrmDialog>
      ) : null}
    </>
  );
}

type ItemDialog = { readonly kind: 'add' } | { readonly kind: 'edit' | 'manual' | 'vat'; readonly item: PriceListItem };
type ItemFilter = 'all' | 'manual' | 'vat';

const ITEM_PAGE_SIZE = 50;

/** Giá trị sắp xếp của cột dòng giá: cách tính theo nhãn, còn lại theo trường. */
function itemSortValue(row: PriceListItem, key: string): unknown {
  if (key === 'priceMode') return PRICE_MODE_LABELS[row.priceMode];
  return (row as unknown as Record<string, unknown>)[key];
}

function PriceListItems({ priceListId, canManage, onChanged }: { priceListId: string; canManage: boolean; onChanged: () => void }) {
  const [detail, setDetail] = useState<PriceListDetail>();
  const [error, setError] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const [dialog, setDialog] = useState<ItemDialog | null>(null);
  const [pasting, setPasting] = useState(false);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<ItemFilter>('all');
  const [sort, setSort] = useState<SortState>();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(ITEM_PAGE_SIZE);

  useEffect(() => {
    setError(undefined);
    getPriceList(priceListId)
      .then(setDetail)
      .catch((cause) => setError(errorMessage(cause, 'Không tải được dòng giá.')));
  }, [priceListId, attempt]);

  const applyChange = useCallback(
    (next: PriceListDetail) => {
      setDetail(next);
      onChanged();
    },
    [onChanged],
  );

  const listType = detail?.listType;

  const columns = useMemo<DataColumn<PriceListItem>[]>(() => {
    const columns: DataColumn<PriceListItem>[] = [
      { title: 'Mã mặt hàng', dataIndex: 'materialCode', width: 150, render: (value: string) => <CodeCell value={value} /> },
      {
        title: 'Tên mặt hàng',
        dataIndex: 'materialName',
        width: 300,
        render: (value: string, row) => (
          <span className={styles.cellWithPill}>
            {value}
            {row.sourceActive === false ? <StatusPill tone="neutral">Ngừng dùng ở Kho</StatusPill> : null}
          </span>
        ),
      },
      { title: 'Đơn vị tính', dataIndex: 'unit', width: 110 },
      {
        title: 'Đơn giá',
        dataIndex: 'price',
        width: 160,
        ...NUMERIC_COLUMN,
        render: (value: number | null) => (value === null ? <span className={styles.muted}>{priceText(value)}</span> : priceText(value)),
      },
    ];
    if (listType === 'DERIVED') {
      columns.push({
        title: 'Cách tính',
        dataIndex: 'priceMode',
        width: 130,
        render: (value: PriceMode) => <StatusPill tone={value === 'MANUAL' ? 'info' : 'neutral'}>{PRICE_MODE_LABELS[value]}</StatusPill>,
      });
    }
    columns.push({
      title: 'Thuế suất',
      dataIndex: 'vatRate',
      width: listType === 'DERIVED' ? 180 : 110,
      ...NUMERIC_COLUMN,
      render: (value: number, row) =>
        listType === 'DERIVED' && row.vatManual ? (
          <span className={styles.cellWithPill}>
            <StatusPill tone="info">{VAT_MANUAL_TAG}</StatusPill>
            {formatPercent(value)}
          </span>
        ) : (
          formatPercent(value)
        ),
    });
    // Bảng mặc định lấy hết từ Kho, không có thao tác ghi trên dòng.
    if (!canManage || !listType || listType === 'DEFAULT') return columns;
    columns.push(
      actionsColumn<PriceListItem>(
        (row) =>
          listType === 'DERIVED' ? (
            <>
              <IconAction label={`Nhập giá tay ${row.materialCode}`} icon={<Tag size={15} />} onClick={() => setDialog({ kind: 'manual', item: row })} />
              {row.priceMode === 'MANUAL' ? (
                <IconAction
                  label={`Bỏ giá tay ${row.materialCode}`}
                  icon={<Undo2 size={15} />}
                  confirm={{
                    title: 'Bỏ giá tay?',
                    description: 'Dòng quay về giá theo tỷ lệ của bảng mặc định.',
                    okText: 'Bỏ giá tay',
                    onConfirm: async () => {
                      try {
                        applyChange(await clearManualPrice(priceListId, row.id));
                        toast.success('Đã bỏ giá tay.');
                      } catch (cause) {
                        toast.error(errorMessage(cause, 'Không bỏ được giá tay.'));
                      }
                    },
                  }}
                />
              ) : null}
              <IconAction label={`Nhập thuế suất tay ${row.materialCode}`} icon={<Percent size={15} />} onClick={() => setDialog({ kind: 'vat', item: row })} />
              {row.vatManual ? (
                <IconAction
                  label={`Bỏ thuế suất tay ${row.materialCode}`}
                  icon={<Undo2 size={15} />}
                  confirm={{
                    title: 'Bỏ thuế suất tay?',
                    description: 'Dòng quay về thuế suất của bảng giá mặc định (theo Kho).',
                    okText: 'Bỏ thuế suất tay',
                    onConfirm: async () => {
                      try {
                        applyChange(await clearPriceListVatRate(priceListId, row.id));
                        toast.success('Đã bỏ thuế suất tay.');
                      } catch (cause) {
                        toast.error(errorMessage(cause, 'Không bỏ được thuế suất tay.'));
                      }
                    },
                  }}
                />
              ) : null}
            </>
          ) : (
            <>
              <IconAction label="Sửa" icon={<Pencil size={15} />} onClick={() => setDialog({ kind: 'edit', item: row })} />
              <IconAction
                label="Xoá"
                icon={<Trash2 size={15} />}
                danger
                confirm={{
                  title: 'Xoá dòng giá?',
                  okText: 'Xoá',
                  onConfirm: async () => {
                    try {
                      applyChange(await deletePriceListItem(priceListId, row.id));
                      toast.success('Đã xoá dòng giá.');
                    } catch (cause) {
                      toast.error(errorMessage(cause, 'Không xoá được dòng giá.'));
                    }
                  },
                }}
              />
            </>
          ),
        listType === 'DERIVED' ? 140 : 84,
      ),
    );
    return columns;
  }, [applyChange, canManage, listType, priceListId]);

  const items = detail?.items ?? [];
  const filtered = useMemo(() => {
    const words = search.trim().toLocaleLowerCase('vi-VN');
    return items.filter(
      (row) =>
        (!words || `${row.materialCode} ${row.materialName}`.toLocaleLowerCase('vi-VN').includes(words)) &&
        (filter === 'all' || (filter === 'manual' ? row.priceMode === 'MANUAL' : row.vatManual)),
    );
  }, [items, search, filter]);
  const sorted = useMemo(() => sortRows(filtered, sort, itemSortValue), [filtered, sort]);
  const pageCount = Math.max(1, Math.ceil(sorted.length / pageSize));
  const current = Math.min(page, pageCount);
  const pageRows = sorted.slice((current - 1) * pageSize, current * pageSize);
  const filtering = Boolean(search) || filter !== 'all';

  const closeAndApply = (next: PriceListDetail) => {
    setDialog(null);
    applyChange(next);
  };

  return (
    <Card
      flush
      aria-label="Dòng giá"
      title={detail ? `Dòng giá: ${detail.code} · ${detail.name}` : 'Dòng giá'}
      subtitle={detail ? `${priceListTypeLabel(detail)} · ${items.length.toLocaleString('vi-VN')} dòng` : undefined}
      extra={
        canManage && listType === 'MANUAL' ? (
          <>
            <button type="button" className={styles.buttonGhost} onClick={() => setPasting(true)}>
              <ClipboardPaste size={14} /> Dán từ bảng tính
            </button>
            <button type="button" className={styles.buttonGhost} onClick={() => setDialog({ kind: 'add' })}>
              <Plus size={14} /> Thêm dòng giá
            </button>
          </>
        ) : undefined
      }
    >
      {listType === 'DEFAULT' ? (
        <div className={local.cardNote}>
          <Callout tone="info">
            Mặt hàng, đơn vị tính, giá bán và thuế suất lấy từ Kho qua "Đồng bộ"; không sửa trong CRM. Muốn đổi thuế suất, sửa ở danh mục hàng hóa
            của Kho rồi đồng bộ lại.
          </Callout>
        </div>
      ) : listType === 'DERIVED' ? (
        <div className={local.cardNote}>
          <Callout tone="info">
            Giá theo tỷ lệ {formatPercent(detail?.ratioPercent)} của bảng giá mặc định, làm tròn đến đồng. Dòng nhập giá tay giữ giá khi đồng bộ hoặc
            đổi tỷ lệ. Thuế suất theo bảng mặc định (Kho), trừ dòng nhập thuế suất tay.
          </Callout>
        </div>
      ) : null}
      <FilterBar
        active={filtering}
        onReset={() => {
          setSearch('');
          setFilter('all');
          setPage(1);
        }}
      >
        <SearchInput
          value={search}
          onChange={(value) => {
            setSearch(value);
            setPage(1);
          }}
          placeholder="Tìm theo mã, tên mặt hàng…"
          aria-label="Tìm dòng giá"
        />
        {listType === 'DERIVED' ? (
          <ChipGroup<ItemFilter>
            aria-label="Lọc dòng giá"
            value={filter}
            onChange={(value) => {
              setFilter(value);
              setPage(1);
            }}
            options={[
              { value: 'all', label: 'Tất cả', count: items.length },
              { value: 'manual', label: 'Giá tay', count: items.filter((row) => row.priceMode === 'MANUAL').length },
              { value: 'vat', label: VAT_MANUAL_TAG, count: items.filter((row) => row.vatManual).length },
            ]}
          />
        ) : null}
      </FilterBar>
      <DataTable<PriceListItem>
        tableId={`crm.settings.price-list-items.${listType ?? 'any'}`}
        aria-label="Bảng dòng giá"
        rowKey="id"
        columns={columns}
        rows={pageRows}
        loading={!detail && !error}
        error={error}
        onRetry={() => setAttempt((value) => value + 1)}
        sort={sort}
        onSortChange={(next) => {
          setSort(next);
          setPage(1);
        }}
        noun="dòng giá"
        empty={
          filtering
            ? { title: 'Không có dòng giá phù hợp', description: 'Thử tìm bằng từ khác hoặc bỏ bộ lọc.' }
            : { title: 'Bảng giá chưa có dòng nào', description: listType === 'MANUAL' && canManage ? 'Thêm dòng giá hoặc dán từ bảng tính.' : undefined }
        }
        pagination={{
          page: current,
          total: sorted.length,
          pageSize,
          onChange: setPage,
          onPageSizeChange: (size) => {
            setPageSize(size);
            setPage(1);
          },
          pageSizeOptions: [20, 50, 100, 200],
        }}
      />
      {dialog?.kind === 'add' ? (
        <AddPriceItemsDialog priceListId={priceListId} onClose={() => setDialog(null)} onSaved={closeAndApply} />
      ) : dialog?.kind === 'edit' ? (
        <EditPriceItemDialog priceListId={priceListId} item={dialog.item} onClose={() => setDialog(null)} onSaved={closeAndApply} />
      ) : dialog?.kind === 'manual' ? (
        <ManualPriceDialog priceListId={priceListId} item={dialog.item} onClose={() => setDialog(null)} onSaved={closeAndApply} />
      ) : dialog?.kind === 'vat' ? (
        <VatRateDialog priceListId={priceListId} item={dialog.item} onClose={() => setDialog(null)} onSaved={closeAndApply} />
      ) : null}
      {pasting ? (
        <PasteDialog
          priceListId={priceListId}
          onClose={() => setPasting(false)}
          onSaved={(next) => {
            setPasting(false);
            applyChange(next);
          }}
        />
      ) : null}
    </Card>
  );
}

interface PastedRow {
  readonly key: string;
  readonly materialCode: string;
  readonly materialName: string;
  readonly unit: string;
  readonly price: number;
  readonly vatRate: number | undefined;
}

function PasteDialog({
  priceListId,
  onClose,
  onSaved,
}: {
  priceListId: string;
  onClose: () => void;
  onSaved: (detail: PriceListDetail) => void;
}) {
  const [text, setText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>();
  const parsed = useMemo(() => parsePastedItems(text), [text]);
  const previewRows = useMemo<PastedRow[]>(
    () => parsed.items.map((item, index) => ({ key: `${item.materialId}:${index}`, materialCode: item.materialCode, materialName: item.materialName, unit: item.unit, price: item.price, vatRate: item.vatRate })),
    [parsed.items],
  );
  const previewColumns = useMemo<DataColumn<PastedRow>[]>(
    () => [
      { title: 'Mã', dataIndex: 'materialCode', width: 130, render: (value: string) => <CodeCell value={value} /> },
      { title: 'Tên mặt hàng', dataIndex: 'materialName', width: 240 },
      { title: 'ĐVT', dataIndex: 'unit', width: 90 },
      { title: 'Đơn giá', dataIndex: 'price', width: 140, ...NUMERIC_COLUMN, render: (value: number) => priceText(value) },
      { title: 'Thuế suất', dataIndex: 'vatRate', width: 100, ...NUMERIC_COLUMN, render: (value: number | undefined) => formatPercent(value) },
    ],
    [],
  );

  async function submit() {
    if (parsed.errors.length) return setError(parsed.errors.slice(0, 5).join(' '));
    if (!parsed.items.length) return setError('Chưa có dòng giá nào để nhập.');
    setSubmitting(true);
    setError(undefined);
    try {
      onSaved(await upsertPriceListItems(priceListId, { items: parsed.items }));
      toast.success(`Đã nhập ${parsed.items.length} dòng giá.`);
    } catch (cause) {
      setError(errorMessage(cause, 'Không nhập được dòng giá.'));
      setSubmitting(false);
    }
  }

  return (
    <CrmDialog
      open
      extraWide
      title="Dán dòng giá từ bảng tính"
      subtitle="Mỗi dòng: Id mặt hàng, Mã, Tên, Đơn vị tính, Đơn giá, Thuế suất (tuỳ chọn). Dòng tiêu đề tự bỏ qua."
      submitLabel={parsed.items.length ? `Nhập ${parsed.items.length} dòng` : 'Nhập'}
      dirty={Boolean(text.trim())}
      submitDisabled={!parsed.items.length || parsed.errors.length > 0}
      submitting={submitting}
      error={error}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      <Field label="Dữ liệu dán" wide hint={parsed.errors.length ? undefined : `${parsed.items.length} dòng hợp lệ`}>
        <textarea className={`${styles.textarea} ${styles.mono}`} rows={8} value={text} onChange={(event) => setText(event.target.value)} />
      </Field>
      {parsed.errors.length ? (
        <Callout tone="danger" title={`${parsed.errors.length} dòng chưa hợp lệ`}>
          {parsed.errors.slice(0, 5).join(' ')}
          {parsed.errors.length > 5 ? ` Và ${parsed.errors.length - 5} lỗi khác.` : ''}
        </Callout>
      ) : null}
      {previewRows.length ? (
        <DataTable<PastedRow>
          tableId="crm.settings.price-list-paste"
          aria-label="Xem trước dòng giá dán"
          rowKey="key"
          columns={previewColumns}
          rows={previewRows}
          clientSort
          noun="dòng"
          scrollY={260}
        />
      ) : null}
    </CrmDialog>
  );
}
