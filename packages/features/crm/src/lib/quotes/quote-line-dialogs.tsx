'use client';

/**
 * Hộp thoại của dòng hàng báo giá: chọn nhiều mặt hàng từ danh mục Kho để thêm hoặc chèn (`MaterialPicker`), sửa một
 * dòng (`LineDialog`) và xem một dòng chỉ đọc (`LineDetailsDialog`). Ô số dùng `VnNumberInput` (gõ 10000 hiện 10.000).
 */
import {
  DEFAULT_QUOTE_LINE_PICKER_COLUMNS,
  PRICE_SOURCE_LABELS,
  QUOTE_FREE_LINE_NAME_MAX,
  QUOTE_LINE_DEVICE_TEXT_MAX,
  QUOTE_LINE_PICKER_COLUMNS,
  isQuoteFreeLine,
  quoteLineDeviceText,
  type CrmCatalogMaterial,
  type QuoteLine,
  type QuoteLineError,
  type QuoteLineInput,
  type QuoteLinePickerColumn,
} from '@enterprise-platform/contracts-crm';
import { VnNumberInput } from '@enterprise-platform/shared-ui';
import { PackageSearch } from 'lucide-react';
import { useEffect, useId, useState, type ReactNode } from 'react';
import { CatalogPager, CatalogSearchBar, catalogKindLabel, useCatalogSearch } from '../components/catalog-search';
import { CrmDialog, Field, StatusPill } from '../components/crm-ui';
import { loadQuoteLinePickerSettings } from '../crm-api';
import { formatPercent, parseNumber, parseVatRate } from '../pricing/pricing.model';
import { formatMoney } from '../sales.model';
import styles from '../sales.module.scss';
import { CodeCell, DataTable, Dash, FormSection, InfoItem, InfoList, MoneyCell, NUMERIC_COLUMN, type DataColumn } from '../ui';
import {
  addLinesLabel,
  buildLines,
  describeLineErrors,
  duplicatePicks,
  duplicateWarning,
  lineErrorsHint,
  parseQuantity,
  setPicked,
  setPickedOverridePrice,
  setPickedOverrideVat,
  setPickedQuantity,
  vatPlaceholder,
  type PickedMap,
} from './quote-line-picker.model';
import {
  EMPTY_DEVICE_TEXTS,
  deviceTextsOf,
  isDeviceTextsEmpty,
  parseDeviceTexts,
  sameDeviceTexts,
  type DeviceTexts,
} from './quote-line-device.model';
import { PriceHistoryPanel, PriceHistoryPopover, usePriceHistory, type PricedFor } from './quote-price-history';
import local from './quote-workspace.module.scss';

/** Mẫu báo giá tính thuế theo tổng đơn: ô thuế suất dòng bị khoá. */
export const TAX_BY_ORDER_HINT = 'Mẫu này tính thuế theo tổng đơn';

const quantityText = (value: number | null | undefined) =>
  value === null || value === undefined ? '' : value.toLocaleString('vi-VN', { maximumFractionDigits: 3 });

/** Kết quả thêm lô thất bại: câu chung và lỗi theo dòng (nếu có). */
export interface AddFailure {
  readonly message: string;
  readonly lineErrors: readonly QuoteLineError[];
}

const NO_PRICED_MATERIAL = 'Chưa có mặt hàng nào có giá bán cho khách này.';

/** Ba ô Thiết bị của dòng (nhà máy, cấp áp kV, ký hiệu thiết bị) cho phiếu khối lượng Testinghub. */
function DeviceFields({ value, error, onChange }: { value: DeviceTexts; error?: string; onChange: (next: DeviceTexts) => void }) {
  return (
    <FormSection title="Thiết bị">
      <Field label="Nhà máy" error={error}>
        <input
          className={styles.input}
          maxLength={QUOTE_LINE_DEVICE_TEXT_MAX}
          value={value.plant}
          aria-invalid={error ? true : undefined}
          onChange={(event) => onChange({ ...value, plant: event.target.value })}
        />
      </Field>
      <Field label="Cấp áp (kV)">
        <VnNumberInput className={styles.input} maxDecimals={2} value={value.voltage} onChange={(voltage) => onChange({ ...value, voltage })} />
      </Field>
      <Field label="Thiết bị" wide>
        <input
          className={styles.input}
          maxLength={QUOTE_LINE_DEVICE_TEXT_MAX}
          value={value.device}
          aria-invalid={error ? true : undefined}
          onChange={(event) => onChange({ ...value, device: event.target.value })}
        />
      </Field>
    </FormSection>
  );
}

/**
 * Chọn nhiều mặt hàng từ danh mục Kho (`GET /catalog/materials`) rồi thêm một lần (`POST .../lines/batch`, tất cả hoặc
 * không). Tập đã chọn giữ khi đổi từ khoá tìm; bấm cả dòng để chọn hoặc bỏ chọn.
 */
export function MaterialPicker({
  pricedFor,
  existingMaterialIds,
  initialSearch = '',
  beforeLineNo,
  taxByOrder = false,
  onClose,
  onAdd,
}: {
  /** Phiên bản báo giá: chỉ liệt kê mặt hàng có giá bán cho báo giá này. */
  pricedFor: PricedFor;
  existingMaterialIds: ReadonlySet<string>;
  /** Chữ đã gõ ở ô tìm của bảng dòng hàng. */
  initialSearch?: string;
  /** Chèn trước dòng này (menu "Chèn"); rỗng là thêm cuối. */
  beforeLineNo?: number;
  /** Mẫu tính thuế theo tổng đơn: thuế dòng là 0, khoá ô thuế suất. */
  taxByOrder?: boolean;
  onClose: () => void;
  onAdd: (lines: QuoteLineInput[]) => Promise<AddFailure | undefined>;
}) {
  const catalog = useCatalogSearch(pricedFor, initialSearch);
  const [picked, setPickedState] = useState<PickedMap>(new Map());
  const [onlyPicked, setOnlyPicked] = useState(false);
  const [confirmingDuplicates, setConfirmingDuplicates] = useState(false);
  const [invalidIds, setInvalidIds] = useState<readonly string[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const [lineErrors, setLineErrors] = useState<readonly string[]>([]);
  const [lineHint, setLineHint] = useState<string>();
  const [shown, setShown] = useState<readonly QuoteLinePickerColumn[]>(DEFAULT_QUOTE_LINE_PICKER_COLUMNS);
  const [device, setDevice] = useState<DeviceTexts>(EMPTY_DEVICE_TEXTS);
  const [deviceError, setDeviceError] = useState<string>();
  /** Ô "Đơn giá ghi đè" đang được chọn: hiện gợi ý giá của mặt hàng đó. */
  const [pricing, setPricing] = useState<{ materialId: string; input: HTMLElement }>();
  const priceHistory = usePriceHistory(pricedFor, pricing?.materialId);
  const priceHintId = useId();

  // Cột hiện do quản trị chọn ở Cài đặt; không tải được thì hiện mọi cột.
  useEffect(() => {
    let active = true;
    loadQuoteLinePickerSettings()
      .then((settings) => active && setShown(settings.columns))
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  const update = (next: PickedMap) => {
    setPickedState(next);
    setConfirmingDuplicates(false);
    setInvalidIds([]);
    setLineErrors([]);
    setLineHint(undefined);
    setError(undefined);
  };
  const duplicates = duplicatePicks(picked, existingMaterialIds);
  const rows = onlyPicked ? [...picked.values()].map((entry) => entry.material) : catalog.items;

  const columns = ((): DataColumn<CrmCatalogMaterial>[] => {
    const optional: Record<QuoteLinePickerColumn, DataColumn<CrmCatalogMaterial>> = {
      name: { title: 'Tên', dataIndex: 'name', width: 240 },
      kind: { title: 'Nhóm', dataIndex: 'kind', width: 110, render: (value: string | null) => catalogKindLabel(value) },
      tradeCategory: {
        title: 'Phân loại',
        dataIndex: 'tradeCategory',
        width: 150,
        render: (value: string | null | undefined) => value || <Dash />,
      },
      unit: { title: 'ĐVT', dataIndex: 'unit', width: 80 },
      totalAvailable: {
        title: 'Tồn khả dụng',
        dataIndex: 'totalAvailable',
        width: 120,
        ...NUMERIC_COLUMN,
        sortValue: (row) => (row.kind === 'SERVICE' ? null : (row.totalAvailable ?? 0)),
        render: (value: number | null, row) => (row.kind === 'SERVICE' ? <span className={styles.muted}>Dịch vụ</span> : quantityText(value ?? 0)),
      },
      avgCost: { title: 'Giá vốn bình quân', dataIndex: 'avgCost', width: 150, ...NUMERIC_COLUMN, render: (value: number | null) => <MoneyCell value={value} /> },
      salePrice: {
        title: 'Giá bán đề xuất (Kho)',
        dataIndex: 'salePrice',
        width: 160,
        ...NUMERIC_COLUMN,
        render: (value: number | null | undefined) => <MoneyCell value={value} />,
      },
    };
    const inputColumn = (
      key: string,
      title: string,
      width: number,
      cell: (row: CrmCatalogMaterial, entry: NonNullable<ReturnType<PickedMap['get']>>) => ReactNode,
      sortValue: (row: CrmCatalogMaterial) => unknown,
    ): DataColumn<CrmCatalogMaterial> => ({
      title,
      key,
      width,
      sortValue,
      render: (_: unknown, row) => {
        const entry = picked.get(row.id);
        return entry ? cell(row, entry) : <span className={styles.muted}>—</span>;
      },
    });
    return [
      {
        title: 'Mã',
        dataIndex: 'code',
        width: 150,
        render: (value: string, row) => (
          <span className={local.lineMaterial}>
            <CodeCell value={value} />
            {existingMaterialIds.has(row.id) ? <StatusPill tone="warning">Đã có trong báo giá</StatusPill> : null}
          </span>
        ),
      },
      ...QUOTE_LINE_PICKER_COLUMNS.filter((key) => shown.includes(key)).map((key) => optional[key]),
      inputColumn(
        'quantity',
        'Số lượng',
        120,
        (row, entry) => (
          <VnNumberInput
            className={styles.input}
            maxDecimals={3}
            aria-label={`Số lượng ${row.code}`}
            aria-invalid={invalidIds.includes(row.id) || undefined}
            value={entry.quantity}
            onChange={(value) => update(setPickedQuantity(picked, row.id, value))}
          />
        ),
        (row) => parseQuantity(picked.get(row.id)?.quantity ?? ''),
      ),
      inputColumn(
        'overridePrice',
        'Đơn giá ghi đè',
        150,
        (row, entry) => (
          <VnNumberInput
            className={styles.input}
            maxDecimals={0}
            aria-label={`Đơn giá ghi đè ${row.code}`}
            placeholder="Theo bảng giá"
            value={entry.overridePrice ?? ''}
            aria-describedby={pricing?.materialId === row.id ? priceHintId : undefined}
            onFocus={(event) => setPricing({ materialId: row.id, input: event.currentTarget })}
            onBlur={() => setPricing(undefined)}
            onChange={(value) => update(setPickedOverridePrice(picked, row.id, value))}
          />
        ),
        (row) => parseNumber(picked.get(row.id)?.overridePrice ?? ''),
      ),
      inputColumn(
        'overrideVat',
        'Thuế suất (%)',
        130,
        (row, entry) => (
          <VnNumberInput
            className={styles.input}
            maxDecimals={2}
            aria-label={`Thuế suất ${row.code}`}
            aria-invalid={(!taxByOrder && invalidIds.includes(row.id)) || undefined}
            placeholder={taxByOrder ? 'Theo tổng đơn' : vatPlaceholder(row)}
            title={taxByOrder ? TAX_BY_ORDER_HINT : undefined}
            disabled={taxByOrder}
            value={taxByOrder ? '' : (entry.overrideVat ?? '')}
            onChange={(value) => update(setPickedOverrideVat(picked, row.id, value))}
          />
        ),
        (row) => parseNumber(picked.get(row.id)?.overrideVat ?? ''),
      ),
    ];
  })();

  async function save() {
    const built = buildLines(picked, { taxByOrder });
    if (!built.ok) {
      setInvalidIds(built.invalidIds);
      return setError(built.error);
    }
    // Ô Thiết bị áp cho mọi dòng của lần thêm này.
    const parsedDevice = parseDeviceTexts(device);
    if (!parsedDevice.ok) {
      setDeviceError(parsedDevice.error);
      return setError(parsedDevice.error);
    }
    setDeviceError(undefined);
    const lines = isDeviceTextsEmpty(device) ? built.lines : built.lines.map((line) => ({ ...line, ...parsedDevice.value }));
    if (duplicates.length && !confirmingDuplicates) {
      setConfirmingDuplicates(true);
      return;
    }
    setSaving(true);
    try {
      const failure = await onAdd(lines);
      if (failure) {
        setError(failure.message);
        setLineErrors(describeLineErrors(failure.lineErrors, picked));
        setLineHint(lineErrorsHint(failure.lineErrors));
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <CrmDialog
      open
      extraWide
      title={beforeLineNo ? `Chèn dòng trước dòng ${beforeLineNo}` : 'Thêm dòng báo giá'}
      submitLabel={addLinesLabel(picked.size, confirmingDuplicates)}
      submitting={saving}
      dirty={picked.size > 0 || !isDeviceTextsEmpty(device)}
      error={error ?? catalog.error}
      footerStart={<span className={styles.muted}>Đã chọn {picked.size} mặt hàng</span>}
      notice={
        confirmingDuplicates && duplicates.length ? (
          <p className={`${styles.warning} ${local.noticeBox}`} role="alert">
            {duplicateWarning(duplicates)}
          </p>
        ) : lineErrors.length ? (
          <div className={`${styles.warning} ${local.noticeBox}`}>
            <ul role="alert">
              {lineErrors.map((text) => (
                <li key={text}>{text}</li>
              ))}
            </ul>
            {lineHint ? <p className={styles.muted}>{lineHint}</p> : null}
          </div>
        ) : undefined
      }
      onClose={onClose}
      onSubmit={() => void save()}
    >
      <DeviceFields value={device} error={deviceError} onChange={setDevice} />
      <CatalogSearchBar catalog={catalog} />
      {/* Luôn giữ chỗ: hiện thanh sau khi tick làm bảng tụt xuống, cú bấm kế tiếp trúng nhầm dòng. */}
      <div className={local.pickerBar}>
        <span>
          Đã chọn <strong>{picked.size}</strong> mặt hàng
        </span>
        <button
          type="button"
          className={styles.linkButton}
          disabled={!picked.size && !onlyPicked}
          onClick={() => setOnlyPicked((value) => !value)}
        >
          {onlyPicked ? 'Hiện kết quả tìm' : 'Chỉ hiện đã chọn'}
        </button>
        <button type="button" className={styles.linkButton} disabled={!picked.size} onClick={() => update(new Map())}>
          Bỏ chọn tất cả
        </button>
      </div>
      <DataTable<CrmCatalogMaterial>
        tableId="crm.quote.material-picker"
        aria-label="Mặt hàng trong danh mục"
        rowKey="id"
        columns={columns}
        rows={rows}
        clientSort
        loading={catalog.loading}
        scrollY={320}
        noun="mặt hàng"
        rowClassName={(row) => (picked.has(row.id) ? local.rowPicked : '')}
        rowSelection={{
          type: 'checkbox',
          selectedRowKeys: [...picked.keys()],
          onSelect: (row, on) => update(setPicked(picked, [row], on)),
          onSelectAll: (on, _selected, changed) => update(setPicked(picked, changed, on)),
        }}
        onRowClick={(row) => update(setPicked(picked, [row], !picked.has(row.id)))}
        empty={
          onlyPicked
            ? { title: 'Chưa chọn mặt hàng nào.' }
            : { title: 'Không tìm thấy mặt hàng', description: NO_PRICED_MATERIAL, icon: <PackageSearch size={22} /> }
        }
      />
      {onlyPicked ? null : <CatalogPager catalog={catalog} />}
      {pricing && picked.has(pricing.materialId) ? <PriceHistoryPopover id={priceHintId} anchor={pricing.input} state={priceHistory} /> : null}
    </CrmDialog>
  );
}

/** Phần thay đổi khi sửa một dòng. */
export interface LinePatch {
  /** Chỉ có ở dòng tự do: tên hàng hoá, dịch vụ. */
  readonly freeName?: string;
  readonly quantity: number;
  readonly unit: string;
  readonly overrideUnitPrice: number | null;
  readonly overrideDiscountPercent: number | null;
  readonly overrideVatRate: number | null;
  readonly plantName: string | null;
  readonly voltageKv: number | null;
  readonly deviceName: string | null;
}

/** Thông tin giá đang áp của dòng (đầu hộp sửa và hộp xem). */
function LinePricing({ line, costHidden }: { line: QuoteLine; costHidden?: boolean }) {
  return (
    <InfoList columns={3}>
      <InfoItem label="Đơn giá gốc">{formatMoney(line.listPrice)}</InfoItem>
      <InfoItem label="Nguồn giá">
        {PRICE_SOURCE_LABELS[line.priceSource]}
        {line.priceReferenceCode ? ` ${line.priceReferenceCode}` : ''}
      </InfoItem>
      <InfoItem label="Chính sách đề xuất">{formatPercent(line.policyPercent)}</InfoItem>
      <InfoItem label="Chiết khấu đang áp">
        {formatPercent(line.discountPercent)}
        {line.overridden ? ' (ghi đè)' : ''}
      </InfoItem>
      <InfoItem label="Đơn giá sau CK">{formatMoney(line.unitPrice)}</InfoItem>
      <InfoItem label="Thành tiền">{formatMoney(line.lineAmount)}</InfoItem>
      <InfoItem label="VAT">{`${formatMoney(line.vatAmount)} (${formatPercent(line.vatRate)})`}</InfoItem>
      <InfoItem label="Tồn khả dụng">
        {line.materialKind === 'SERVICE' ? 'Không quản lý' : line.availableStock === null ? 'Không rõ' : quantityText(line.availableStock)}
      </InfoItem>
      {costHidden ? null : (
        <InfoItem label="Giá vốn dự kiến">
          {isQuoteFreeLine(line) ? 'Không có (dòng tự do)' : line.estUnitCost === null && line.materialKind !== 'SERVICE' ? 'Chưa có' : formatMoney(line.estCost)}
        </InfoItem>
      )}
    </InfoList>
  );
}

/** Giá trị ban đầu của các ô sửa dòng (giá trị chuẩn của `VnNumberInput`). */
function lineTexts(line: QuoteLine) {
  return {
    quantity: String(line.quantity),
    unit: line.unit,
    price: line.overrideUnitPrice === null ? '' : String(line.overrideUnitPrice),
    discount: line.overrideDiscountPercent === null ? '' : String(line.overrideDiscountPercent),
    vat: line.overrideVatRate == null ? '' : String(line.overrideVatRate),
  };
}

/**
 * Sửa số lượng, đơn vị, ghi đè đơn giá hoặc chiết khấu (ghi đè luôn cần duyệt), thuế suất sửa tay (không cần duyệt).
 */
export function LineDialog({
  line,
  pricedFor,
  lockDiscountOverride = false,
  lockVatOverride = false,
  costHidden,
  onClose,
  onSave,
}: {
  line: QuoteLine;
  /** Phiên bản báo giá chứa dòng: để tra gợi ý giá. */
  pricedFor: PricedFor;
  /** Mẫu chiết khấu theo tổng đơn: không ghi đè % chiết khấu theo dòng. */
  lockDiscountOverride?: boolean;
  /** Mẫu thuế theo tổng đơn: thuế dòng là 0, không sửa thuế suất dòng. */
  lockVatOverride?: boolean;
  costHidden?: boolean;
  onClose: () => void;
  onSave: (patch: LinePatch) => Promise<void>;
}) {
  const free = isQuoteFreeLine(line);
  const priceHistory = usePriceHistory(pricedFor, free ? undefined : line.materialId);
  const [initial] = useState(() => ({ ...lineTexts(line), name: line.materialName }));
  const [name, setName] = useState(initial.name);
  const [nameError, setNameError] = useState<string>();
  const [quantity, setQuantity] = useState(initial.quantity);
  const [unit, setUnit] = useState(initial.unit);
  const [price, setPrice] = useState(initial.price);
  const [discount, setDiscount] = useState(initial.discount);
  const [vat, setVat] = useState(initial.vat);
  const [initialDevice] = useState(() => deviceTextsOf(line));
  const [device, setDevice] = useState(initialDevice);
  const [deviceError, setDeviceError] = useState<string>();
  const [quantityError, setQuantityError] = useState<string>();
  const [vatError, setVatError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const dirty =
    name !== initial.name ||
    quantity !== initial.quantity ||
    unit !== initial.unit ||
    price !== initial.price ||
    discount !== initial.discount ||
    vat !== initial.vat ||
    !sameDeviceTexts(device, initialDevice);
  // Dòng tự do: đơn giá là giá bán, không phải ghi đè nên không cần duyệt.
  const overriding = !free && Boolean(price.trim() || (!lockDiscountOverride && discount.trim()));

  async function save() {
    const amount = parseQuantity(quantity);
    if (amount === undefined || amount <= 0) {
      setQuantityError('Số lượng phải lớn hơn 0.');
      return setError('Số lượng phải lớn hơn 0.');
    }
    setQuantityError(undefined);
    if (free) {
      if (!name.trim()) return setNameError('Vui lòng nhập tên hàng hoá, dịch vụ.');
      if (!unit.trim()) return setError('Vui lòng nhập đơn vị tính.');
      if (!price.trim() || !Number.isFinite(parseNumber(price) ?? Number.NaN)) return setError('Vui lòng nhập đơn giá.');
    }
    setNameError(undefined);
    if (!free && !lockDiscountOverride && price.trim() && discount.trim()) return setError('Chỉ ghi đè đơn giá hoặc chiết khấu, không ghi đè cả hai.');
    const parsedVat = !lockVatOverride && vat.trim() ? parseVatRate(vat) : undefined;
    if (parsedVat && !parsedVat.ok) return setVatError(parsedVat.error);
    setVatError(undefined);
    const parsedDevice = parseDeviceTexts(device);
    if (!parsedDevice.ok) {
      setDeviceError(parsedDevice.error);
      return setError(parsedDevice.error);
    }
    setDeviceError(undefined);
    setError(undefined);
    setSaving(true);
    try {
      await onSave({
        ...(free ? { freeName: name.trim() } : {}),
        quantity: amount,
        unit: unit.trim(),
        overrideUnitPrice: price.trim() ? (parseNumber(price) ?? Number.NaN) : null,
        overrideDiscountPercent: !free && !lockDiscountOverride && discount.trim() ? (parseNumber(discount) ?? Number.NaN) : null,
        overrideVatRate: lockVatOverride ? (line.overrideVatRate ?? null) : parsedVat?.ok ? parsedVat.value : null,
        ...parsedDevice.value,
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <CrmDialog
      open
      wide
      title={free ? `Dòng ${line.lineNo}: dòng tự do` : `Dòng ${line.lineNo}: ${line.materialCode}`}
      subtitle={free ? undefined : line.materialName}
      submitting={saving}
      dirty={dirty}
      error={error}
      notice={
        overriding ? (
          <p className={`${styles.warning} ${local.noticeBox}`} role="status">
            Ghi đè giá hoặc chiết khấu: báo giá phải được duyệt trước khi gửi khách.
          </p>
        ) : null
      }
      onClose={onClose}
      onSubmit={() => void save()}
    >
      {free ? null : <LinePricing line={line} costHidden={costHidden} />}
      {free ? (
        <FormSection title="Hàng hoá, dịch vụ" columns={1}>
          <Field label="Tên hàng hoá, dịch vụ" required error={nameError}>
            <input
              className={styles.input}
              maxLength={QUOTE_FREE_LINE_NAME_MAX}
              value={name}
              aria-invalid={nameError ? true : undefined}
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
        </FormSection>
      ) : null}
      <FormSection title="Số lượng">
        <Field label="Số lượng" required error={quantityError}>
          <VnNumberInput className={styles.input} maxDecimals={3} value={quantity} aria-invalid={quantityError ? true : undefined} onChange={setQuantity} />
        </Field>
        <Field label="Đơn vị tính" required>
          <input className={styles.input} maxLength={50} value={unit} onChange={(event) => setUnit(event.target.value)} />
        </Field>
      </FormSection>
      {free ? (
        <FormSection title="Giá bán" columns={1}>
          <Field label="Đơn giá" required>
            <VnNumberInput className={styles.input} maxDecimals={0} value={price} onChange={setPrice} />
          </Field>
        </FormSection>
      ) : (
      <FormSection title="Ghi đè giá">
        <Field label="Ghi đè đơn giá sau CK" hint={`Đơn giá gốc ${formatMoney(line.listPrice)}`}>
          <VnNumberInput className={styles.input} maxDecimals={0} placeholder="Theo bảng giá" value={price} onChange={setPrice} />
        </Field>
        <Field
          label="Ghi đè chiết khấu (%)"
          hint={lockDiscountOverride ? 'Mẫu báo giá tính chiết khấu theo tổng đơn' : `Chính sách đề xuất ${formatPercent(line.policyPercent)}`}
        >
          <VnNumberInput
            className={styles.input}
            maxDecimals={2}
            placeholder={lockDiscountOverride ? undefined : 'Theo chính sách'}
            value={lockDiscountOverride ? '' : discount}
            disabled={lockDiscountOverride}
            onChange={setDiscount}
          />
        </Field>
      </FormSection>
      )}
      {free ? null : <PriceHistoryPanel state={priceHistory} />}
      <FormSection title="Thuế" columns={1}>
        <Field label="Thuế suất (%)" error={vatError} hint={lockVatOverride ? TAX_BY_ORDER_HINT : `Hiện tại ${formatPercent(line.vatRate)}; sửa không cần duyệt`}>
          <VnNumberInput
            className={styles.input}
            maxDecimals={2}
            placeholder={lockVatOverride ? undefined : free ? 'Mặc định' : 'Theo bảng giá'}
            value={lockVatOverride ? '' : vat}
            disabled={lockVatOverride}
            aria-invalid={vatError ? true : undefined}
            onChange={setVat}
          />
        </Field>
      </FormSection>
      <DeviceFields value={device} error={deviceError} onChange={setDevice} />
    </CrmDialog>
  );
}

/** Xem một dòng của báo giá đã khoá (không còn Nháp hoặc người chỉ có quyền xem). */
export function LineDetailsDialog({ line, costHidden, onClose }: { line: QuoteLine; costHidden?: boolean; onClose: () => void }) {
  return (
    <CrmDialog open wide hideCancel title={`Dòng ${line.lineNo}: ${line.materialCode || 'dòng tự do'}`} subtitle={`${line.materialName} (chỉ xem)`} submitLabel="Đóng" onClose={onClose} onSubmit={onClose}>
      <InfoList columns={3}>
        <InfoItem label="Số lượng">{`${quantityText(line.quantity)} ${line.unit}`}</InfoItem>
        <InfoItem label="Ghi đè đơn giá">{line.overrideUnitPrice === null ? null : formatMoney(line.overrideUnitPrice)}</InfoItem>
        <InfoItem label="Ghi đè chiết khấu">{line.overrideDiscountPercent === null ? null : formatPercent(line.overrideDiscountPercent)}</InfoItem>
        <InfoItem label="Thuế suất sửa tay">{line.overrideVatRate == null ? null : formatPercent(line.overrideVatRate)}</InfoItem>
        <InfoItem label="Thiết bị">{quoteLineDeviceText(line) || null}</InfoItem>
      </InfoList>
      <LinePricing line={line} costHidden={costHidden} />
      {line.appliedPolicies.length ? (
        <p className={styles.muted}>
          Chính sách đã áp: {line.appliedPolicies.map((policy) => `${policy.code} (${formatPercent(policy.percent)})`).join(', ')}
        </p>
      ) : null}
    </CrmDialog>
  );
}
