'use client';

import {
  PRICE_SOURCE_LABELS,
  type PricedLine,
  type PriceListItem,
  type PricingResult,
  type QuotePreviewLine,
} from '@enterprise-platform/contracts-crm';
import { SearchableSelect, VnNumberInput, type SearchableSelectOption } from '@enterprise-platform/shared-ui';
import { DatePickerInput } from '@enterprise-platform/shared-ui/date-picker';
import { Calculator, Download, ListOrdered, Plus, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Field, StatusPill } from '../components/crm-ui';
import { errorMessage, getPriceList, previewQuote } from '../crm-api';
import { groupOptions, useCrm } from '../crm-context';
import styles from '../sales.module.scss';
import { SettingsHeader } from '../settings/settings-kit';
import { Callout, Card, DataTable, FormSection, IconAction, MoneyCell, NUMERIC_COLUMN, type DataColumn } from '../ui';
import local from './pricing.module.scss';
import { NO_PRICE_LISTS_TEXT, PICK_PRICE_LIST_FIRST, PriceListSelect, priceListOptions, todayInVietnam, usePriceLists } from './price-list-select';
import { QuickAddCustomer } from '../components/quick-add-customer';
import { useCustomerOptions } from './pricing-options';
import { buildPricingSheet, formatMoney, formatPercent, parseInputNumber, parseVatRate } from './pricing.model';

interface LineDraft {
  readonly key: number;
  materialId: string;
  unit: string;
  quantity: string;
  overrideUnitPrice: string;
  overrideDiscountPercent: string;
  overrideVatRate: string;
}

type Material = Pick<PriceListItem, 'materialId' | 'materialCode' | 'materialName' | 'unit' | 'price'>;

let lineKey = 0;
function emptyLine(): LineDraft {
  lineKey += 1;
  return { key: lineKey, materialId: '', unit: '', quantity: '1', overrideUnitPrice: '', overrideDiscountPercent: '', overrideVatRate: '' };
}

/**
 * "Thử tính giá": gọi `POST /pricing/quote-preview` để quản trị bán hàng kiểm
 * bảng giá và chính sách vừa cấu hình áp đúng (TC-UAT-04) trước khi báo giá dùng.
 * Bảng giá chọn tay, bắt buộc (chọn khách không đổi bảng giá); mặt hàng chọn trong các dòng của bảng giá đã chọn.
 */
export function QuotePreviewPanel() {
  const { groups } = useCrm();
  const [materials, setMaterials] = useState<Material[]>([]);
  const [customerId, setCustomerId] = useState('');
  const [groupId, setGroupId] = useState('');
  const [priceListId, setPriceListId] = useState('');
  const { lists: priceLists, loaded: priceListsLoaded } = usePriceLists();
  const [date, setDate] = useState('');
  const [lines, setLines] = useState<LineDraft[]>(() => [emptyLine()]);
  const [shipping, setShipping] = useState('');
  const [shippingVat, setShippingVat] = useState('10');
  const [result, setResult] = useState<PricingResult>();
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string>();
  const customers = useCustomerOptions();

  // Mặt hàng lấy theo dòng của bảng giá đã chọn (dòng chưa có giá vẫn chọn được, nhập đơn giá ghi đè).
  useEffect(() => {
    setMaterials([]);
    if (!priceListId) return undefined;
    let alive = true;
    getPriceList(priceListId)
      .then((detail) => {
        if (!alive) return;
        const seen = new Map<string, Material>();
        for (const item of detail.items) {
          const key = `${item.materialId}|${item.unit}`;
          if (!seen.has(key)) seen.set(key, item);
        }
        setMaterials([...seen.values()].sort((left, right) => left.materialCode.localeCompare(right.materialCode)));
      })
      .catch((cause) => alive && setError(errorMessage(cause, 'Không tải được mặt hàng trong bảng giá.')));
    return () => {
      alive = false;
    };
  }, [priceListId]);

  const priceDate = date || todayInVietnam();
  const noPriceLists = priceListsLoaded && !priceListOptions(priceLists, priceDate).length;

  const materialOptions = useMemo<SearchableSelectOption[]>(
    () =>
      materials.map((material) => ({
        value: `${material.materialId}|${material.unit}`,
        label: material.materialName,
        badge: material.materialCode,
        description: material.unit,
      })),
    [materials],
  );

  // Giá gốc hiển thị: kết quả tính gần nhất nếu đúng mặt hàng (đã xét ngày, nhóm khách), chưa có thì giá trong bảng giá.
  const listPriceOf = (line: LineDraft, index: number): number | undefined => {
    if (!line.materialId) return undefined;
    const priced = result?.lines.find((entry) => entry.index === index && entry.materialId === line.materialId);
    if (priced) return priced.listPrice;
    return materials.find((entry) => entry.materialId === line.materialId && entry.unit === line.unit)?.price ?? undefined;
  };

  const update = (key: number, patch: Partial<LineDraft>) => setLines((current) => current.map((line) => (line.key === key ? { ...line, ...patch } : line)));

  async function run() {
    setError(undefined);
    if (!priceListId) return setError('Vui lòng chọn bảng giá.');
    const payload: QuotePreviewLine[] = [];
    for (const [index, line] of lines.entries()) {
      const material = materials.find((entry) => entry.materialId === line.materialId && entry.unit === line.unit);
      if (!line.materialId) return setError(`Dòng ${index + 1}: vui lòng chọn mặt hàng.`);
      const vat = line.overrideVatRate.trim() ? parseVatRate(line.overrideVatRate, parseInputNumber) : undefined;
      if (vat && !vat.ok) return setError(`Dòng ${index + 1}: ${vat.error}`);
      payload.push({
        materialId: line.materialId,
        materialCode: material?.materialCode,
        materialName: material?.materialName,
        unit: line.unit,
        quantity: parseInputNumber(line.quantity) ?? Number.NaN,
        overrideUnitPrice: line.overrideUnitPrice.trim() ? (parseInputNumber(line.overrideUnitPrice) ?? Number.NaN) : null,
        overrideDiscountPercent: line.overrideDiscountPercent.trim() ? (parseInputNumber(line.overrideDiscountPercent) ?? Number.NaN) : null,
        overrideVatRate: vat?.ok ? vat.value : null,
      });
    }
    const shippingAmount = shipping.trim() ? parseInputNumber(shipping) : undefined;
    setRunning(true);
    try {
      setResult(
        await previewQuote({
          customerId: customerId || null,
          customerGroupId: customerId ? null : groupId || null,
          priceListId,
          date: date || null,
          lines: payload,
          shipping: shippingAmount === undefined ? null : { amount: shippingAmount, vatRate: parseInputNumber(shippingVat) ?? null },
        }),
      );
    } catch (cause) {
      setResult(undefined);
      setError(errorMessage(cause, 'Không tính được giá.'));
    } finally {
      setRunning(false);
    }
  }

  return (
    <>
      <SettingsHeader
        tab="quote-preview"
        description="Chọn bảng giá, khách hoặc nhóm khách và vài mặt hàng để xem chính sách nào áp, chiết khấu, thuế, tổng tiền ra sao. Không lưu gì."
      />
      <Card title="Điều kiện tính giá" icon={<Calculator size={16} aria-hidden />} aria-label="Thử tính giá">
        <FormSection columns={4}>
          <Field label="Bảng giá" required hint={noPriceLists ? NO_PRICE_LISTS_TEXT : priceListId ? undefined : PICK_PRICE_LIST_FIRST}>
            <PriceListSelect lists={priceLists} date={priceDate} value={priceListId} onChange={setPriceListId} />
          </Field>
          <Field label="Khách hàng" hint="Nhóm khách lấy theo hồ sơ">
            <QuickAddCustomer
              onChosen={(created) => {
                customers.add({ value: created.id, label: created.name, badge: created.code });
                setCustomerId(created.id);
              }}
            >
              <SearchableSelect
                options={customers.options}
                value={customerId}
                placeholder="Tìm khách theo tên, mã"
                emptyText="Không tìm thấy khách hàng"
                clearable
                onSearchChange={customers.onSearchChange}
                onChange={setCustomerId}
              />
            </QuickAddCustomer>
          </Field>
          <Field label="Hoặc nhóm khách hàng" hint={customerId ? 'Đã chọn khách: nhóm theo hồ sơ khách' : undefined}>
            <SearchableSelect
              options={groupOptions(groups)}
              value={customerId ? '' : groupId}
              placeholder="Không thuộc nhóm"
              disabled={Boolean(customerId)}
              clearable
              onChange={setGroupId}
            />
          </Field>
          <Field label="Ngày tính giá" hint="Bỏ trống là hôm nay">
            <DatePickerInput value={date || undefined} onChange={setDate} height={38} placeholder="Hôm nay" aria-label="Ngày tính giá" />
          </Field>
          <Field label="Phí vận chuyển (VND)">
            <VnNumberInput className={styles.input} maxDecimals={0} value={shipping} placeholder="Không có" onChange={setShipping} />
          </Field>
          <Field label="Thuế suất vận chuyển (%)">
            <VnNumberInput className={styles.input} maxDecimals={2} value={shippingVat} onChange={setShippingVat} />
          </Field>
        </FormSection>
      </Card>

      <Card
        title="Dòng hàng"
        subtitle="Mặt hàng chọn trong bảng giá đã chọn; ô ghi đè bỏ trống là theo bảng giá và chính sách."
        icon={<ListOrdered size={16} aria-hidden />}
        aria-label="Dòng hàng thử tính"
        extra={
          <button type="button" className={styles.buttonGhost} onClick={() => setLines((current) => [...current, emptyLine()])}>
            <Plus size={14} /> Thêm dòng
          </button>
        }
      >
        <div className={local.lineGrid} role="list" aria-label="Các dòng hàng">
          <div className={local.lineHead} aria-hidden>
            <span>#</span>
            <span>Mặt hàng</span>
            <span>Số lượng</span>
            <span>Đơn vị tính</span>
            <span>Giá trước chiết khấu</span>
            <span>Ghi đè đơn giá</span>
            <span>Ghi đè CK (%)</span>
            <span>Ghi đè VAT (%)</span>
            <span />
          </div>
          {lines.map((line, index) => (
            <div key={line.key} className={local.line} role="listitem">
              <span className={local.lineIndex}>{index + 1}</span>
              <SearchableSelect
                options={materialOptions}
                value={line.materialId ? `${line.materialId}|${line.unit}` : ''}
                placeholder={priceListId ? 'Chọn mặt hàng trong bảng giá' : PICK_PRICE_LIST_FIRST}
                emptyText="Chưa có mặt hàng nào trong bảng giá"
                disabled={!priceListId}
                name={`Mặt hàng dòng ${index + 1}`}
                onChange={(value) => {
                  const [materialId = '', unit = ''] = value.split('|');
                  update(line.key, { materialId, unit });
                }}
              />
              <VnNumberInput className={styles.input} maxDecimals={3} aria-label="Số lượng" value={line.quantity} onChange={(value) => update(line.key, { quantity: value })} />
              <input className={styles.input} aria-label="Đơn vị tính" value={line.unit} onChange={(event) => update(line.key, { unit: event.target.value })} />
              <input
                className={`${styles.input} ${local.readonlyInput}`}
                readOnly
                tabIndex={-1}
                aria-label="Giá trước chiết khấu (giá gốc)"
                placeholder="Chọn mặt hàng"
                value={formatMoney(listPriceOf(line, index))}
              />
              <VnNumberInput
                className={styles.input}
                maxDecimals={2}
                aria-label="Ghi đè đơn giá"
                placeholder="Theo bảng giá"
                value={line.overrideUnitPrice}
                onChange={(value) => update(line.key, { overrideUnitPrice: value })}
              />
              <VnNumberInput
                className={styles.input}
                maxDecimals={2}
                aria-label="Ghi đè CK (%)"
                placeholder="Theo chính sách"
                value={line.overrideDiscountPercent}
                onChange={(value) => update(line.key, { overrideDiscountPercent: value })}
              />
              <VnNumberInput
                className={styles.input}
                maxDecimals={2}
                aria-label="Ghi đè VAT (%)"
                placeholder="Theo bảng giá"
                value={line.overrideVatRate}
                onChange={(value) => update(line.key, { overrideVatRate: value })}
              />
              <IconAction
                label={`Bỏ dòng ${index + 1}`}
                icon={<Trash2 size={15} />}
                danger
                disabled={lines.length === 1}
                onClick={() => setLines((current) => current.filter((entry) => entry.key !== line.key))}
              />
            </div>
          ))}
        </div>
        {error ? (
          <Callout tone="danger" role="alert">
            {error}
          </Callout>
        ) : null}
        <div className={local.runBar}>
          <span className={styles.muted}>
            {lines.length} dòng · ngày tính giá {priceDate.split('-').reverse().join('/')}
          </span>
          <button
            type="button"
            className={styles.buttonPrimary}
            disabled={running || !priceListId}
            title={priceListId ? undefined : PICK_PRICE_LIST_FIRST}
            onClick={() => void run()}
          >
            <Calculator size={15} aria-hidden /> {running ? 'Đang tính…' : 'Tính giá'}
          </button>
        </div>
      </Card>
      {result ? <PreviewResult result={result} /> : null}
    </>
  );
}

/** Ghi file Excel (xlsx) từ đúng kết quả đang hiện; tải thư viện khi bấm. */
async function exportSheet(result: PricingResult): Promise<void> {
  const XLSX = await import('xlsx');
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(buildPricingSheet(result)), 'Bảng tính giá');
  XLSX.writeFile(workbook, `bang-tinh-gia-${result.date}.xlsx`);
}

function PreviewResult({ result }: { result: PricingResult }) {
  const columns = useMemo<DataColumn<PricedLine>[]>(
    () => [
      { title: '#', dataIndex: 'index', width: 56, ...NUMERIC_COLUMN, render: (value: number) => value + 1 },
      {
        title: 'Mặt hàng',
        key: 'material',
        width: 260,
        sortValue: (row) => row.materialCode ?? row.materialName ?? '',
        render: (_: unknown, row) => (
          <span>
            <span className={styles.mono}>{row.materialCode ?? ''}</span> {row.materialName ?? ''}
          </span>
        ),
      },
      { title: 'SL', dataIndex: 'quantity', width: 110, ...NUMERIC_COLUMN, render: (value: number, row) => `${formatMoney(value)} ${row.unit}` },
      { title: 'Giá trước CK (giá gốc)', dataIndex: 'listPrice', width: 160, ...NUMERIC_COLUMN, render: (value: number) => <MoneyCell value={value} /> },
      {
        title: 'Nguồn giá',
        key: 'source',
        width: 160,
        sortValue: (row) => PRICE_SOURCE_LABELS[row.priceSource],
        render: (_: unknown, row) => `${PRICE_SOURCE_LABELS[row.priceSource]}${row.priceReferenceCode ? ` ${row.priceReferenceCode}` : ''}`,
      },
      {
        title: 'Chính sách đã áp',
        key: 'policies',
        width: 220,
        sortValue: (row) => row.appliedPolicies.map((policy) => policy.code).join(', '),
        render: (_: unknown, row) =>
          row.appliedPolicies.length ? (
            row.appliedPolicies.map((policy) => (
              <span key={policy.policyId} className={local.policyTag}>
                {policy.code}: {formatPercent(policy.percent)}
                {policy.exclusive ? ' (độc quyền)' : ''}
              </span>
            ))
          ) : (
            <span className={styles.muted}>Không có</span>
          ),
      },
      {
        title: 'Chiết khấu',
        dataIndex: 'discountPercent',
        width: 160,
        ...NUMERIC_COLUMN,
        render: (_: unknown, row) => (
          <span className={styles.cellWithPill}>
            {formatPercent(row.discountPercent)}
            {row.cappedAt !== null ? <StatusPill tone="warning">Chạm trần</StatusPill> : null}
            {row.overridden ? <StatusPill tone="info">Ghi đè</StatusPill> : null}
          </span>
        ),
      },
      { title: 'Đơn giá sau CK', dataIndex: 'unitPriceAfterDiscount', width: 140, ...NUMERIC_COLUMN, render: (value: number) => <MoneyCell value={value} /> },
      { title: 'Thành tiền', dataIndex: 'lineAmount', width: 140, ...NUMERIC_COLUMN, render: (value: number) => <MoneyCell value={value} /> },
      {
        title: 'VAT',
        dataIndex: 'vatAmount',
        width: 170,
        ...NUMERIC_COLUMN,
        render: (_: unknown, row) => (
          <span className={styles.cellWithPill}>
            {`${formatMoney(row.vatAmount)} (${formatPercent(row.vatRate)})`}
            {row.vatOverridden ? <StatusPill tone="info">Sửa tay</StatusPill> : null}
          </span>
        ),
      },
      { title: 'Cộng', dataIndex: 'lineTotal', width: 140, ...NUMERIC_COLUMN, render: (value: number) => <MoneyCell value={value} /> },
    ],
    [],
  );
  const totals = result.totals;
  return (
    <Card
      flush
      title={`Kết quả ngày ${result.date.split('-').reverse().join('/')}`}
      subtitle={`Trần tổng chiết khấu: ${formatPercent(result.discountCapPercent)}.`}
      aria-label="Kết quả tính giá"
      extra={
        <button type="button" className={styles.buttonGhost} onClick={() => void exportSheet(result)}>
          <Download size={14} /> Xuất bảng tính giá
        </button>
      }
    >
      <DataTable<PricedLine> tableId="crm.settings.quote-preview-result" aria-label="Bảng kết quả tính giá" rowKey="index" columns={columns} rows={result.lines} clientSort noun="dòng" />
      <div className={local.totalsBox}>
        <dl className={local.totals}>
          <dt>Tiền hàng theo giá gốc</dt>
          <dd>{formatMoney(totals.grossAmount)}</dd>
          <dt>Chiết khấu</dt>
          <dd>{formatMoney(totals.discountAmount)}</dd>
          <dt>Tiền hàng sau chiết khấu</dt>
          <dd>{formatMoney(totals.netAmount)}</dd>
          {result.shipping ? (
            <>
              <dt>Phí vận chuyển (VAT {formatPercent(result.shipping.vatRate)})</dt>
              <dd>{formatMoney(result.shipping.amount)}</dd>
            </>
          ) : null}
          <dt>Tiền thuế VAT</dt>
          <dd>{formatMoney(totals.vatAmount)}</dd>
          <dt className={local.grandTotal}>Tổng cộng</dt>
          <dd className={local.grandTotal}>{formatMoney(totals.totalAmount)}</dd>
        </dl>
      </div>
    </Card>
  );
}
