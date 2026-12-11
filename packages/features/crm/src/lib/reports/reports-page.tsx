'use client';

import {
  CONVERSION_STAGES,
  CONVERSION_STAGE_LABELS,
  SALES_ALERT_KINDS,
  SALES_ALERT_KIND_LABELS,
  SALES_REPORT_DIMENSION_LABELS,
  type ConversionOwnerRow,
  type ConversionReport,
  type ConversionStep,
  type OverdueOrderRow,
  type ReceivableReport,
  type ReceivableReportCustomerRow,
  type SalesAlert,
  type SalesAlertKind,
  type SalesAlertList,
  type SalesReport,
  type SalesReportDimension,
  type SalesReportRow,
} from '@enterprise-platform/contracts-crm';
import { SearchableSelect, toast } from '@enterprise-platform/shared-ui';
import { DatePickerInput } from '@enterprise-platform/shared-ui/date-picker';
import { Table } from 'antd';
import { BellRing, BookOpen, ChartColumn, Download, Filter, Wallet } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { StatusPill } from '../components/crm-ui';
import { useDebounced } from '../components/use-debounced';
import { errorMessage, loadConversionReport, loadReceivableReport, loadSalesAlerts, loadSalesReport } from '../crm-api';
import { groupOptions, labelOptions, useCrm } from '../crm-context';
import { formatMoney, personName } from '../sales.model';
import styles from '../sales.module.scss';
import {
  Callout,
  Card,
  ChipGroup,
  DataTable,
  DateCell,
  FilterBar,
  FilterItem,
  IconAction,
  MoneyCell,
  NumberCell,
  PageHeader,
  PersonChip,
  PersonSelect,
  PrimaryCell,
  SearchInput,
  Stat,
  StatGrid,
  TabBar,
  TextCell,
  actionsColumn,
  type DataColumn,
} from '../ui';
import { useReportTable } from './report-table';
import report from './reports.module.scss';
import {
  REPORT_TABS,
  alertCounts,
  alertDaysText,
  alertsSheet,
  barPercent,
  conversionSheet,
  exportFileName,
  periodPresets,
  receivableSheets,
  salesRowLabel,
  salesSheet,
  vietnamToday,
  type ReportTab,
  type Sheet,
} from './reports.model';

/** Bộ lọc chung của các tab; mỗi tab dùng phần của mình. */
interface Filters {
  readonly from: string;
  readonly to: string;
  readonly ownerUserId: string;
  readonly customerGroupId: string;
  readonly region: string;
}

/** Ghi file Excel từ đúng dữ liệu đang hiện (đã lọc phạm vi ở server). Tải thư viện khi bấm. */
async function downloadWorkbook(fileName: string, sheets: readonly Sheet[]): Promise<void> {
  const XLSX = await import('xlsx');
  const workbook = XLSX.utils.book_new();
  for (const sheet of sheets) {
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(sheet.rows.map((row) => [...row])), sheet.name);
  }
  XLSX.writeFile(workbook, fileName);
}

/**
 * Tải dữ liệu một báo cáo; bộ lọc đổi (so theo JSON) thì tải lại và bỏ kết quả cũ đang chờ. `loader` là hàm cố định
 * của `crm-api`. `reload` tải lại với đúng bộ lọc đang dùng (nút Thử lại).
 */
function useReport<Q extends object, T>(query: Q, loader: (query: Q) => Promise<T>, fallback: string) {
  const key = JSON.stringify(query);
  const [data, setData] = useState<T>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setLoading(true);
    loader(JSON.parse(key) as Q)
      .then((next) => {
        if (!active) return;
        setData(next);
        setError(undefined);
      })
      .catch((cause) => active && setError(errorMessage(cause, fallback)))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [key, loader, fallback, attempt]);
  const reload = useCallback(() => setAttempt((value) => value + 1), []);
  return { data, loading, error, reload };
}

const TAB_DESCRIPTIONS: Readonly<Record<ReportTab, string>> = {
  sales: 'Doanh thu chưa VAT, giá vốn thực tế và lợi nhuận gộp theo dòng đã giao trong kỳ.',
  conversion: 'Số dự án bán hàng, báo giá, hợp đồng, đơn bán tạo trong kỳ và tỷ lệ chuyển sang bước sau.',
  alerts: 'Báo giá chờ duyệt, hợp đồng sắp hết hạn và đơn giao trễ cần xử lý. Bấm một dòng để mở.',
  receivables: 'Dư nợ phải thu theo khách hàng và các đơn đã quá hạn thanh toán, tính đến hôm nay.',
};

/**
 * Báo cáo Bán hàng (T7-08): doanh thu, sản lượng, lợi nhuận theo chiều; tỷ lệ chuyển đổi; cảnh báo; công nợ phải thu.
 * Mọi số liệu trong phạm vi dữ liệu của người xem; xuất Excel đúng bảng đang xem.
 */
export function ReportsPage({
  onOpenCustomer,
  onOpenAlert,
  onOpenOrder,
}: {
  onOpenCustomer: (customerId: string) => void;
  onOpenAlert: (alert: SalesAlert) => void;
  onOpenOrder: (orderId: string) => void;
}) {
  const { people, groups, currentUserId } = useCrm();
  const today = useMemo(() => vietnamToday(), []);
  const presets = useMemo(() => periodPresets(today), [today]);
  const [tab, setTab] = useState<ReportTab>('sales');
  const initial = useMemo<Filters>(() => ({ from: presets[0].from, to: today, ownerUserId: '', customerGroupId: '', region: '' }), [presets, today]);
  const [filters, setFilters] = useState<Filters>(initial);
  const [regionText, setRegionText] = useState('');
  const region = useDebounced(regionText.trim(), 400);
  const effective = useMemo(() => ({ ...filters, region }), [filters, region]);
  const nameOf = useCallback((userId: string) => personName(people, userId), [people]);
  const set = (patch: Partial<Filters>) => setFilters((current) => ({ ...current, ...patch }));
  const preset = presets.find((item) => item.from === filters.from && item.to === filters.to)?.id ?? '';
  const periodTab = tab === 'sales' || tab === 'conversion';
  const groupTab = tab === 'sales' || tab === 'receivables';
  const filtered =
    Boolean(filters.ownerUserId) ||
    (groupTab && (Boolean(filters.customerGroupId) || Boolean(regionText))) ||
    (periodTab && (filters.from !== initial.from || filters.to !== initial.to));
  const resetFilters = () => {
    setFilters(initial);
    setRegionText('');
  };

  return (
    <div className={styles.page}>
      <PageHeader title="Báo cáo bán hàng" description="Số liệu trong phạm vi bạn được xem. Xuất Excel đúng bảng đang hiện." />
      <Card flush aria-label="Chọn báo cáo và bộ lọc">
        <div className={report.tabs}>
          <TabBar aria-label="Báo cáo" tabs={REPORT_TABS} value={tab} onChange={setTab} />
        </div>
        <div className={report.filters}>
          <FilterBar active={filtered} onReset={resetFilters}>
            {periodTab ? (
              <>
                <ChipGroup
                  aria-label="Kỳ báo cáo"
                  options={presets.map((item) => ({ value: item.id, label: item.label }))}
                  value={preset}
                  onChange={(id) => {
                    const picked = presets.find((item) => item.id === id);
                    if (picked) set({ from: picked.from, to: picked.to });
                  }}
                />
                <span className={report.dateRange}>
                  <span className={report.date}>
                    <DatePickerInput value={filters.from} max={filters.to} onChange={(from) => from && set({ from })} height={34} aria-label="Từ ngày" />
                  </span>
                  <span className={report.dateDash} aria-hidden="true">
                    –
                  </span>
                  <span className={report.date}>
                    <DatePickerInput value={filters.to} min={filters.from} onChange={(to) => to && set({ to })} height={34} aria-label="Đến ngày" />
                  </span>
                </span>
              </>
            ) : null}
            <FilterItem wide>
              <PersonSelect
                people={people}
                currentUserId={currentUserId}
                value={filters.ownerUserId}
                placeholder="Mọi nhân viên"
                aria-label="Nhân viên phụ trách"
                onChange={(ownerUserId) => set({ ownerUserId })}
              />
            </FilterItem>
            {groupTab ? (
              <>
                <FilterItem>
                  <SearchableSelect
                    options={groupOptions(groups)}
                    value={filters.customerGroupId}
                    placeholder="Mọi nhóm khách"
                    clearable
                    onChange={(customerGroupId) => set({ customerGroupId })}
                  />
                </FilterItem>
                <SearchInput value={regionText} onChange={setRegionText} placeholder="Khu vực (đúng tên)" aria-label="Khu vực" />
              </>
            ) : null}
          </FilterBar>
        </div>
      </Card>
      <div role="tabpanel" aria-label={REPORT_TABS.find((item) => item.id === tab)?.label} className={report.panel}>
        <p className={report.tabDescription}>{TAB_DESCRIPTIONS[tab]}</p>
        {tab === 'sales' ? (
          <SalesTab filters={effective} nameOf={nameOf} today={today} />
        ) : tab === 'conversion' ? (
          <ConversionTab filters={effective} nameOf={nameOf} today={today} />
        ) : tab === 'alerts' ? (
          <AlertsTab ownerUserId={filters.ownerUserId} nameOf={nameOf} today={today} onOpen={onOpenAlert} />
        ) : (
          <ReceivablesTab filters={effective} nameOf={nameOf} today={today} onOpenCustomer={onOpenCustomer} onOpenOrder={onOpenOrder} />
        )}
      </div>
    </div>
  );
}

function ExportButton({ disabled, onExport }: { disabled: boolean; onExport: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className={styles.buttonGhost}
      disabled={disabled || busy}
      onClick={() => {
        setBusy(true);
        onExport()
          .catch(() => toast.error('Không xuất được file Excel.'))
          .finally(() => setBusy(false));
      }}
    >
      <Download size={14} /> {busy ? 'Đang xuất…' : 'Xuất Excel'}
    </button>
  );
}

/** Lỗi tải lại khi đã có số liệu cũ: báo ở đầu thẻ, vẫn giữ bảng cũ. */
function StaleError({ error, onRetry }: { error?: string; onRetry: () => void }) {
  if (!error) return null;
  return (
    <Callout
      tone="danger"
      role="alert"
      actions={
        <button type="button" className={styles.buttonGhost} onClick={onRetry}>
          Thử lại
        </button>
      }
    >
      {error}
    </Callout>
  );
}

/** Dòng "Tổng cộng" ở chân bảng: mỗi phần tử là một ô theo đúng thứ tự cột. */
function SummaryRow({ cells }: { cells: readonly { readonly content?: ReactNode; readonly align?: 'right' }[] }) {
  return (
    <Table.Summary>
      <Table.Summary.Row className={report.summaryRow}>
        {cells.map((cell, index) => (
          <Table.Summary.Cell key={index} index={index} align={cell.align}>
            {cell.content}
          </Table.Summary.Cell>
        ))}
      </Table.Summary.Row>
    </Table.Summary>
  );
}

const right = (content: ReactNode) => ({ content, align: 'right' as const });
const percentText = (value: number | null) => (value === null ? 'Không xác định' : `${value.toLocaleString('vi-VN')}%`);
const moneyRender = (value: number) => <MoneyCell value={value} danger={value < 0} />;

/** Dòng báo cáo doanh thu có khoá ổn định (nhóm "chưa phân loại" có `key` rỗng). */
type KeyedSalesRow = SalesReportRow & { readonly rowId: string };
/** Cảnh báo có khoá duy nhất: cùng id có thể là báo giá, hợp đồng hay đơn. */
type KeyedAlert = SalesAlert & { readonly rowId: string };

const stepCell = (step: ConversionStep | undefined) =>
  step ? (
    <span className={report.stepCell}>
      <span className={report.number}>{step.count.toLocaleString('vi-VN')}</span>
      {step.stepPercent === null ? null : <span className={report.stepPercent}>{percentText(step.stepPercent)}</span>}
    </span>
  ) : null;

function SalesTab({ filters, nameOf, today }: { filters: Filters; nameOf: (userId: string) => string; today: string }) {
  const [groupBy, setGroupBy] = useState<SalesReportDimension>('owner');
  const query = { ...filters, groupBy };
  const { data, loading, error, reload } = useReport(query, loadSalesReport, 'Không tải được báo cáo doanh thu.');
  const dimension = data?.groupBy ?? groupBy;
  const maxRevenue = Math.max(0, ...(data?.rows ?? []).map((row) => row.revenue));
  const keyed = useMemo<KeyedSalesRow[] | undefined>(() => data?.rows.map((row) => ({ ...row, rowId: row.key ?? '(trống)' })), [data]);
  // Giá vốn, lợi nhuận, biên vắng khi người xem không có `crm.quote.cost.read`: bỏ các cột và thẻ tương ứng.
  const costShown = !data || data.totals.profit !== undefined;
  const columns = useMemo<DataColumn<KeyedSalesRow>[]>(
    () => [
      {
        title: SALES_REPORT_DIMENSION_LABELS[dimension],
        key: 'label',
        width: 280,
        sortValue: (row) => salesRowLabel(dimension, row, nameOf),
        // Chỉ sản phẩm hiện mã (mã mặt hàng trong Kho); khách, nhân viên... không hiện mã.
        render: (_: unknown, row) => <PrimaryCell title={salesRowLabel(dimension, row, nameOf)} sub={dimension === 'material' ? row.code : undefined} />,
      },
      { title: 'Sản lượng', dataIndex: 'quantity', width: 120, align: 'right', render: (value: number) => <NumberCell value={value} /> },
      {
        title: 'Doanh thu (chưa VAT)',
        dataIndex: 'revenue',
        width: 250,
        align: 'right',
        render: (value: number) => (
          <span className={report.barCell}>
            <span className={report.barTrack} aria-hidden="true">
              <span className={report.bar} style={{ width: `${barPercent(value, maxRevenue)}%` }} />
            </span>
            {moneyRender(value)}
          </span>
        ),
      },
      ...(costShown
        ? ([
            { title: 'Giá vốn thực tế', dataIndex: 'costAmount', width: 160, align: 'right', render: moneyRender },
            { title: 'Lợi nhuận gộp', dataIndex: 'profit', width: 160, align: 'right', render: moneyRender },
            { title: 'Biên', dataIndex: 'marginPercent', width: 120, align: 'right', render: (value: number | null) => <span className={report.number}>{percentText(value)}</span> },
          ] as DataColumn<KeyedSalesRow>[])
        : []),
      { title: 'Số đơn', dataIndex: 'orderCount', width: 100, align: 'right', render: (value: number) => <NumberCell value={value} /> },
    ],
    [dimension, maxRevenue, nameOf, costShown],
  );
  const table = useReportTable(keyed, columns);
  return (
    <>
      {data ? (
        <StatGrid aria-label="Tổng doanh thu, lợi nhuận">
          <Stat label="Doanh thu (chưa VAT)" value={formatMoney(data.totals.revenue)} tone="info" />
          {data.totals.profit !== undefined ? (
            <>
              <Stat label="Giá vốn thực tế" value={formatMoney(data.totals.costAmount ?? 0)} />
              <Stat label="Lợi nhuận gộp" value={formatMoney(data.totals.profit)} tone={data.totals.profit < 0 ? 'danger' : 'success'} />
              <Stat label="Biên lợi nhuận" value={percentText(data.totals.marginPercent ?? null)} />
            </>
          ) : null}
          <Stat label="Sản lượng" value={data.totals.quantity.toLocaleString('vi-VN')} />
          <Stat label="Số đơn" value={data.totals.orderCount.toLocaleString('vi-VN')} />
        </StatGrid>
      ) : null}
      <Card
        flush
        icon={<ChartColumn size={16} aria-hidden="true" />}
        title={`Doanh thu, lợi nhuận theo ${SALES_REPORT_DIMENSION_LABELS[groupBy].toLowerCase()}`}
        subtitle={data?.truncated ? 'Chỉ hiện các nhóm doanh thu cao nhất; dòng tổng cộng vẫn tính đủ.' : undefined}
        extra={
          <>
            <span className={report.groupBy}>
              <SearchableSelect
                options={labelOptions(SALES_REPORT_DIMENSION_LABELS)}
                value={groupBy}
                placeholder="Nhóm theo"
                clearable={false}
                searchInDropdown
                hideDropdownSearch
                height={34}
                onChange={(value) => value && setGroupBy(value as SalesReportDimension)}
              />
            </span>
            <ExportButton disabled={!data} onExport={() => downloadWorkbook(exportFileName('bao-cao-doanh-thu', today), [salesSheet(data as SalesReport, nameOf)])} />
          </>
        }
      >
        {data ? <StaleError error={error} onRetry={reload} /> : null}
        <DataTable<KeyedSalesRow>
          tableId="crm.reports.sales"
          aria-label="Bảng doanh thu, lợi nhuận"
          rowKey="rowId"
          columns={columns}
          rows={table.rows}
          loading={loading}
          error={data ? undefined : error}
          onRetry={reload}
          sort={table.sort}
          onSortChange={table.onSortChange}
          pagination={table.pagination}
          noun="nhóm"
          empty={{ title: 'Không có dòng giao nào trong kỳ', description: 'Thử chọn kỳ dài hơn hoặc bỏ bớt bộ lọc.' }}
          summary={
            data && data.rows.length
              ? () => (
                  <SummaryRow
                    cells={[
                      { content: 'Tổng cộng' },
                      right(<NumberCell value={data.totals.quantity} />),
                      right(moneyRender(data.totals.revenue)),
                      ...(costShown
                        ? [right(moneyRender(data.totals.costAmount ?? 0)), right(moneyRender(data.totals.profit ?? 0)), right(percentText(data.totals.marginPercent ?? null))]
                        : []),
                      right(<NumberCell value={data.totals.orderCount} />),
                    ]}
                  />
                )
              : undefined
          }
        />
      </Card>
    </>
  );
}

const STAGE_COLORS = ['#93c5fd', '#60a5fa', '#3b82f6', '#1d4ed8'] as const;

function ConversionTab({ filters, nameOf, today }: { filters: Filters; nameOf: (userId: string) => string; today: string }) {
  const query = { from: filters.from, to: filters.to, ownerUserId: filters.ownerUserId };
  const { data, loading, error, reload } = useReport(query, loadConversionReport, 'Không tải được tỷ lệ chuyển đổi.');
  const opportunities = data?.steps[0]?.count ?? 0;
  const columns = useMemo<DataColumn<ConversionOwnerRow>[]>(
    () => [
      {
        title: 'Nhân viên',
        dataIndex: 'ownerUserId',
        width: 220,
        sortValue: (row) => nameOf(row.ownerUserId),
        render: (value: string) => <PersonChip name={nameOf(value)} userId={value} />,
      },
      ...CONVERSION_STAGES.map((stage, index) => ({
        title: CONVERSION_STAGE_LABELS[stage],
        key: stage,
        width: 140,
        align: 'right' as const,
        sortValue: (row: ConversionOwnerRow) => row.steps[index]?.count ?? null,
        render: (_: unknown, row: ConversionOwnerRow) => stepCell(row.steps[index]),
      })),
      {
        title: 'Tổng',
        key: 'overall',
        width: 120,
        align: 'right',
        sortValue: (row) => row.steps[row.steps.length - 1]?.overallPercent ?? null,
        render: (_: unknown, row) => <strong className={report.number}>{percentText(row.steps[row.steps.length - 1]?.overallPercent ?? null)}</strong>,
      },
    ],
    [nameOf],
  );
  const table = useReportTable(data?.byOwner, columns);
  return (
    <>
      {data ? (
        <Card title="Phễu chuyển đổi" subtitle="Độ dài thanh so với số dự án bán hàng ở bước đầu.">
          <ol className={report.funnel}>
            {data.steps.map((step, index) => (
              <li key={step.stage} className={report.funnelRow}>
                <span className={report.funnelLabel}>{CONVERSION_STAGE_LABELS[step.stage]}</span>
                <span className={report.funnelTrack}>
                  <span
                    className={report.funnelBar}
                    style={{ width: `${Math.max(barPercent(step.count, opportunities), step.count ? 4 : 0)}%`, background: STAGE_COLORS[index] ?? STAGE_COLORS[3] }}
                  />
                  <span className={report.funnelCount}>{step.count.toLocaleString('vi-VN')}</span>
                </span>
                <span className={report.funnelNote}>
                  {step.stepPercent === null ? 'Bước đầu' : `${percentText(step.stepPercent)} so với bước trước`}
                  {step.stage !== 'OPPORTUNITY' ? <small>{percentText(step.overallPercent)} so với bước đầu</small> : null}
                </span>
              </li>
            ))}
          </ol>
        </Card>
      ) : null}
      <Card
        flush
        icon={<Filter size={16} aria-hidden="true" />}
        title="Theo nhân viên"
        subtitle="Số lượng ở mỗi bước, kèm tỷ lệ so với bước trước."
        extra={<ExportButton disabled={!data} onExport={() => downloadWorkbook(exportFileName('ty-le-chuyen-doi', today), [conversionSheet(data as ConversionReport, nameOf)])} />}
      >
        {data ? <StaleError error={error} onRetry={reload} /> : null}
        <DataTable<ConversionOwnerRow>
          tableId="crm.reports.conversion"
          aria-label="Bảng tỷ lệ chuyển đổi theo nhân viên"
          rowKey="ownerUserId"
          columns={columns}
          rows={table.rows}
          loading={loading}
          error={data ? undefined : error}
          onRetry={reload}
          sort={table.sort}
          onSortChange={table.onSortChange}
          pagination={table.pagination}
          noun="nhân viên"
          empty={{ title: 'Không có dự án bán hàng, báo giá, hợp đồng, đơn nào trong kỳ' }}
          summary={
            data && data.byOwner.length
              ? () => (
                  <SummaryRow
                    cells={[
                      { content: 'Tổng cộng' },
                      ...CONVERSION_STAGES.map((_, index) => right(stepCell(data.steps[index]))),
                      right(percentText(data.steps[data.steps.length - 1]?.overallPercent ?? null)),
                    ]}
                  />
                )
              : undefined
          }
        />
      </Card>
    </>
  );
}

const ALERT_TONE: Readonly<Record<SalesAlertKind, 'warning' | 'info' | 'danger'>> = {
  QUOTE_PENDING: 'warning',
  CONTRACT_EXPIRING: 'info',
  DELIVERY_LATE: 'danger',
};

function AlertsTab({
  ownerUserId,
  nameOf,
  today,
  onOpen,
}: {
  ownerUserId: string;
  nameOf: (userId: string) => string;
  today: string;
  onOpen: (alert: SalesAlert) => void;
}) {
  const [kind, setKind] = useState<SalesAlertKind | ''>('');
  const query = { ownerUserId, kind: kind || undefined };
  const { data, loading, error, reload } = useReport(query, loadSalesAlerts, 'Không tải được danh sách cảnh báo.');
  // Số đếm trên nút lọc lấy từ lần tải "Tất cả" gần nhất của đúng nhân viên đang lọc.
  const [counts, setCounts] = useState<{ owner: string; values: Record<SalesAlertKind, number> }>();
  useEffect(() => {
    if (data && !kind && !loading) setCounts({ owner: ownerUserId, values: alertCounts(data.items) });
  }, [data, kind, loading, ownerUserId]);
  const known = counts?.owner === ownerUserId ? counts.values : undefined;
  const keyed = useMemo<KeyedAlert[] | undefined>(() => data?.items.map((row) => ({ ...row, rowId: `${row.kind}:${row.id}` })), [data]);
  const columns = useMemo<DataColumn<KeyedAlert>[]>(
    () => [
      {
        title: 'Loại',
        dataIndex: 'kind',
        width: 190,
        sortValue: (row) => SALES_ALERT_KIND_LABELS[row.kind],
        render: (value: SalesAlertKind) => <StatusPill tone={ALERT_TONE[value]}>{SALES_ALERT_KIND_LABELS[value]}</StatusPill>,
      },
      { title: 'Khách hàng', dataIndex: 'customerName', width: 240, render: (value: string, row) => <PrimaryCell title={value} sub={row.summary} /> },
      { title: 'Ngày', dataIndex: 'date', width: 120, render: (value: string | null) => <DateCell value={value} /> },
      {
        title: 'Số ngày',
        dataIndex: 'days',
        width: 130,
        align: 'right',
        render: (value: number, row) => <span className={row.kind === 'DELIVERY_LATE' ? report.daysLate : report.number}>{alertDaysText(row.kind, value)}</span>,
      },
      {
        title: 'Người phụ trách',
        dataIndex: 'ownerUserId',
        width: 190,
        sortValue: (row) => nameOf(row.ownerUserId),
        render: (value: string) => <PersonChip name={nameOf(value)} userId={value} />,
      },
    ],
    [nameOf],
  );
  const table = useReportTable(keyed, columns);
  const options = [
    { value: '' as const, label: 'Tất cả', count: known ? SALES_ALERT_KINDS.reduce((sum, item) => sum + known[item], 0) : undefined },
    ...SALES_ALERT_KINDS.map((item) => ({ value: item, label: SALES_ALERT_KIND_LABELS[item], count: known?.[item] })),
  ];
  return (
    <Card
      flush
      icon={<BellRing size={16} aria-hidden="true" />}
      title="Cảnh báo bán hàng"
      subtitle={data ? `Hợp đồng sắp hết hạn: còn tối đa ${data.contractExpiringDays} ngày.` : undefined}
      extra={<ExportButton disabled={!data} onExport={() => downloadWorkbook(exportFileName('canh-bao-ban-hang', today), [alertsSheet(data as SalesAlertList, nameOf)])} />}
    >
      <FilterBar aria-label="Lọc cảnh báo">
        <ChipGroup<SalesAlertKind | ''> aria-label="Loại cảnh báo" options={options} value={kind} onChange={setKind} />
      </FilterBar>
      {data ? <StaleError error={error} onRetry={reload} /> : null}
      <DataTable<KeyedAlert>
        tableId="crm.reports.alerts"
        aria-label="Bảng cảnh báo"
        rowKey="rowId"
        columns={columns}
        rows={table.rows}
        loading={loading}
        error={data ? undefined : error}
        onRetry={reload}
        sort={table.sort}
        onSortChange={table.onSortChange}
        pagination={table.pagination}
        noun="cảnh báo"
        onRowClick={onOpen}
        empty={kind ? { title: 'Không có cảnh báo loại này' } : { title: 'Không có cảnh báo nào', description: 'Mọi báo giá, hợp đồng, đơn bán đang đúng hạn.' }}
      />
    </Card>
  );
}

function ReceivablesTab({
  filters,
  nameOf,
  today,
  onOpenCustomer,
  onOpenOrder,
}: {
  filters: Filters;
  nameOf: (userId: string) => string;
  today: string;
  onOpenCustomer: (customerId: string) => void;
  onOpenOrder: (orderId: string) => void;
}) {
  const query = { ownerUserId: filters.ownerUserId, customerGroupId: filters.customerGroupId, region: filters.region };
  const { data, loading, error, reload } = useReport(query, loadReceivableReport, 'Không tải được báo cáo công nợ.');
  const day = (value: string) => value.split('-').reverse().join('/');
  const customerColumns = useMemo<DataColumn<ReceivableReportCustomerRow>[]>(
    () => [
      { title: 'Khách hàng', dataIndex: 'customerName', width: 260, render: (value: string) => <PrimaryCell title={value} /> },
      { title: 'Nhóm khách', dataIndex: 'customerGroupName', width: 150, render: (value: string | null) => <TextCell value={value} /> },
      { title: 'Khu vực', dataIndex: 'region', width: 130, render: (value: string | null) => <TextCell value={value} /> },
      { title: 'Doanh thu ghi nợ', dataIndex: 'revenue', width: 160, align: 'right', render: moneyRender },
      { title: 'Đã thu', dataIndex: 'collected', width: 150, align: 'right', render: moneyRender },
      { title: 'Doanh thu chưa thu', dataIndex: 'uncollectedRevenue', width: 170, align: 'right', render: moneyRender },
      { title: 'Dư nợ', dataIndex: 'balance', width: 160, align: 'right', render: (value: number) => <strong>{moneyRender(value)}</strong> },
      {
        title: 'Đến hạn, quá hạn',
        dataIndex: 'overdueAmount',
        width: 160,
        align: 'right',
        render: (value: number) => (value ? <MoneyCell value={value} danger /> : <TextCell value={null} />),
      },
      { title: 'Hạn kế tiếp', dataIndex: 'nextDueDate', width: 120, render: (value: string | null) => <DateCell value={value} /> },
      {
        title: 'Đơn quá hạn',
        dataIndex: 'overdueOrderCount',
        width: 110,
        align: 'right',
        render: (value: number) => (value ? <NumberCell value={value} /> : <TextCell value={null} />),
      },
      {
        title: 'Người phụ trách',
        dataIndex: 'ownerUserId',
        width: 190,
        sortValue: (row) => nameOf(row.ownerUserId),
        render: (value: string) => <PersonChip name={nameOf(value)} userId={value} />,
      },
      actionsColumn<ReceivableReportCustomerRow>(
        (row) => <IconAction label="Mở sổ công nợ" icon={<BookOpen size={15} />} onClick={() => onOpenCustomer(row.customerId)} />,
        64,
      ),
    ],
    [nameOf, onOpenCustomer],
  );
  const orderColumns = useMemo<DataColumn<OverdueOrderRow>[]>(
    () => [
      // Không có cột mã đơn: ô chính là khách; bấm dòng để mở đơn.
      { title: 'Khách hàng', dataIndex: 'customerName', width: 280, render: (value: string) => <PrimaryCell title={value} /> },
      { title: 'Hạn thanh toán', dataIndex: 'dueDate', width: 130, render: (value: string) => <DateCell value={value} overdue /> },
      { title: 'Quá hạn', dataIndex: 'daysOverdue', width: 110, align: 'right', render: (value: number) => <span className={report.daysLate}>{value} ngày</span> },
      { title: 'Số tiền quá hạn', dataIndex: 'overdueAmount', width: 160, align: 'right', render: (value: number) => <MoneyCell value={value} danger /> },
      {
        title: 'Người phụ trách',
        dataIndex: 'ownerUserId',
        width: 190,
        sortValue: (row) => nameOf(row.ownerUserId),
        render: (value: string) => <PersonChip name={nameOf(value)} userId={value} />,
      },
    ],
    [nameOf],
  );
  const customers = useReportTable(data?.customers, customerColumns);
  const orders = useReportTable(data?.overdueOrders, orderColumns);
  const overdueTotal = (data?.overdueOrders ?? []).reduce((sum, row) => sum + row.overdueAmount, 0);
  return (
    <>
      {data ? (
        <StatGrid aria-label="Tổng công nợ">
          <Stat label="Doanh thu ghi nợ" value={formatMoney(data.totals.revenue)} />
          <Stat label="Đã thu" value={formatMoney(data.totals.collected)} tone="success" />
          <Stat label="Doanh thu chưa thu" value={formatMoney(data.totals.uncollectedRevenue)} />
          <Stat label="Dư nợ" value={formatMoney(data.totals.balance)} tone="info" />
          <Stat
            label="Đến hạn, quá hạn"
            value={formatMoney(data.totals.overdueAmount)}
            tone={data.totals.overdueAmount > 0 ? 'danger' : 'neutral'}
            hint={data.overdueOrders.length ? `${data.overdueOrders.length.toLocaleString('vi-VN')} đơn quá hạn` : 'Không có đơn quá hạn'}
          />
        </StatGrid>
      ) : null}
      <Card
        flush
        icon={<Wallet size={16} aria-hidden="true" />}
        title="Công nợ theo khách hàng"
        subtitle={`Đến ngày ${day(data?.asOf ?? today)}. Bấm một dòng để mở sổ công nợ của khách.`}
        extra={<ExportButton disabled={!data} onExport={() => downloadWorkbook(exportFileName('cong-no-phai-thu', today), receivableSheets(data as ReceivableReport, nameOf))} />}
      >
        {data ? <StaleError error={error} onRetry={reload} /> : null}
        <DataTable<ReceivableReportCustomerRow>
          tableId="crm.reports.receivables"
          aria-label="Bảng công nợ theo khách hàng"
          rowKey="customerId"
          columns={customerColumns}
          rows={customers.rows}
          loading={loading}
          error={data ? undefined : error}
          onRetry={reload}
          sort={customers.sort}
          onSortChange={customers.onSortChange}
          pagination={customers.pagination}
          noun="khách hàng"
          onRowClick={(row) => onOpenCustomer(row.customerId)}
          empty={{ title: 'Chưa có công nợ nào' }}
          summary={
            data && data.customers.length
              ? () => (
                  <SummaryRow
                    cells={[
                      { content: 'Tổng cộng' },
                      {},
                      {},
                      right(moneyRender(data.totals.revenue)),
                      right(moneyRender(data.totals.collected)),
                      right(moneyRender(data.totals.uncollectedRevenue)),
                      right(moneyRender(data.totals.balance)),
                      right(data.totals.overdueAmount ? <MoneyCell value={data.totals.overdueAmount} danger /> : null),
                      {},
                      {},
                      {},
                      {},
                    ]}
                  />
                )
              : undefined
          }
        />
      </Card>
      <Card flush title="Đơn quá hạn thanh toán" subtitle="Bấm một dòng để mở đơn bán.">
        <DataTable<OverdueOrderRow>
          tableId="crm.reports.overdue-orders"
          aria-label="Bảng đơn quá hạn thanh toán"
          rowKey="orderId"
          columns={orderColumns}
          rows={orders.rows}
          loading={loading}
          error={data ? undefined : error}
          onRetry={reload}
          sort={orders.sort}
          onSortChange={orders.onSortChange}
          pagination={orders.pagination}
          noun="đơn"
          onRowClick={(row) => onOpenOrder(row.orderId)}
          empty={{ title: 'Không có đơn quá hạn' }}
          summary={
            data && data.overdueOrders.length
              ? () => <SummaryRow cells={[{ content: 'Tổng cộng' }, {}, {}, right(<MoneyCell value={overdueTotal} danger />), {}]} />
              : undefined
          }
        />
      </Card>
    </>
  );
}
