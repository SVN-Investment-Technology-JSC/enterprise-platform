'use client';

import {
  DASHBOARD_ATTENTION_KINDS,
  DASHBOARD_ATTENTION_LABELS,
  DASHBOARD_PERIODS,
  DASHBOARD_PERIOD_LABELS,
  type CrmCapabilities,
  type DashboardAttentionKind,
  type DashboardAttentionList,
  type DashboardPeriod,
  type DashboardTopCustomer,
  type DashboardTopProduct,
  type SalesDashboard,
} from '@enterprise-platform/contracts-crm';
import { DatePickerInput } from '@enterprise-platform/shared-ui/date-picker';
import { ArrowRight, CalendarRange, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type MouseEvent } from 'react';
import { CrmAntdProvider } from '../components/crm-ui';
import { errorMessage, loadDashboard } from '../crm-api';
import type { CrmView } from '../crm-nav.model';
import sales from '../sales.module.scss';
import {
  Callout,
  Card,
  ChipGroup,
  DataTable,
  ErrorState,
  FilterBar,
  LoadingState,
  MoneyCell,
  NumberCell,
  PageHeader,
  PrimaryCell,
  Stat,
  StatGrid,
  type DataColumn,
} from '../ui';
import { PipelineBars, RevenueTrendChart } from './dashboard-charts';
import {
  ATTENTION_EMPTY,
  ATTENTION_VIEWS,
  GRANULARITY_TEXT,
  SCOPE_TEXT,
  canOpenReports,
  dashboardCards,
  dashboardQuery,
  formatCount,
  formatDay,
  formatVndCompact,
  type DashboardCard,
} from './dashboard.model';
import styles from './dashboard.module.scss';

export interface CrmDashboardProps {
  readonly capabilities: CrmCapabilities;
  readonly navigate: (view: CrmView, sub?: string) => void;
}

type RankedCustomer = DashboardTopCustomer & { readonly rank: number };
type RankedProduct = DashboardTopProduct & { readonly rank: number };

const PERIOD_OPTIONS = DASHBOARD_PERIODS.map((value) => ({ value, label: DASHBOARD_PERIOD_LABELS[value] }));

const rankColumn = { title: '#', dataIndex: 'rank', width: 56, render: (value: number) => <span className={styles.rank}>{value}</span> };

const CUSTOMER_COLUMNS: DataColumn<RankedCustomer>[] = [
  rankColumn,
  { title: 'Khách hàng', dataIndex: 'name', width: 240, render: (value: string, row) => <PrimaryCell title={value} sub={row.code} /> },
  { title: 'Doanh thu', dataIndex: 'revenue', width: 150, align: 'right', render: (value: number) => <MoneyCell value={value} /> },
  { title: 'Lợi nhuận', dataIndex: 'profit', width: 140, align: 'right', render: (value: number) => <MoneyCell value={value} danger={value < 0} /> },
  { title: 'Số đơn', dataIndex: 'orderCount', width: 90, align: 'right', render: (value: number) => <NumberCell value={value} /> },
];

const PRODUCT_COLUMNS: DataColumn<RankedProduct>[] = [
  rankColumn,
  { title: 'Sản phẩm', dataIndex: 'name', width: 240, render: (value: string, row) => <PrimaryCell title={value} sub={row.code} /> },
  { title: 'Sản lượng', dataIndex: 'quantity', width: 110, align: 'right', render: (value: number) => <NumberCell value={value} /> },
  { title: 'Doanh thu', dataIndex: 'revenue', width: 150, align: 'right', render: (value: number) => <MoneyCell value={value} /> },
  { title: 'Lợi nhuận', dataIndex: 'profit', width: 140, align: 'right', render: (value: number) => <MoneyCell value={value} danger={value < 0} /> },
];

function timeOf(date: Date): string {
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

/**
 * Tổng quan Bán hàng: thẻ chỉ số so với kỳ trước, xu hướng doanh thu và đơn mới, dự án bán hàng theo giai đoạn, khách
 * hàng và sản phẩm doanh thu cao nhất, các việc cần chú ý. Mọi con số do server lọc theo phạm vi dữ liệu của người xem.
 * Màn này nằm ngoài `CrmAntdProvider` của các trang khác nên tự bọc để bảng dùng đúng giao diện.
 */
export function CrmDashboard(props: CrmDashboardProps) {
  return (
    <CrmAntdProvider>
      <DashboardContent {...props} />
    </CrmAntdProvider>
  );
}

function DashboardContent({ capabilities, navigate }: CrmDashboardProps) {
  const [period, setPeriod] = useState<DashboardPeriod>('month');
  const [custom, setCustom] = useState<{ from?: string; to?: string }>({});
  const [dashboard, setDashboard] = useState<SalesDashboard>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [loadedAt, setLoadedAt] = useState<Date>();
  const query = useMemo(() => dashboardQuery(period, custom), [period, custom]);

  const reload = useCallback(async () => {
    if (!query) return;
    setLoading(true);
    try {
      setDashboard(await loadDashboard(query));
      setLoadedAt(new Date());
      setError(undefined);
    } catch (cause) {
      setError(errorMessage(cause, 'Không tải được số liệu Tổng quan.'));
    } finally {
      setLoading(false);
    }
  }, [query]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const cards = dashboard ? dashboardCards(dashboard, capabilities) : [];
  const salesView: CrmView = canOpenReports(capabilities) ? 'reports' : 'orders';
  const topCustomers = useMemo<RankedCustomer[]>(() => (dashboard?.topCustomers ?? []).map((row, index) => ({ ...row, rank: index + 1 })), [dashboard]);
  const topProducts = useMemo<RankedProduct[]>(() => (dashboard?.topProducts ?? []).map((row, index) => ({ ...row, rank: index + 1 })), [dashboard]);

  const pickPeriod = (entry: DashboardPeriod) => {
    // Chuyển sang "Tuỳ chọn" thì bắt đầu từ kỳ đang xem, khỏi phải chọn lại cả hai ngày.
    if (entry === 'custom' && dashboard && !custom.from) setCustom(dashboard.range);
    setPeriod(entry);
  };

  return (
    <div className={sales.page}>
      <PageHeader
        title="Tổng quan bán hàng"
        description={
          dashboard
            ? `${SCOPE_TEXT[dashboard.scope]}. So với kỳ trước ${formatDay(dashboard.previous.from)} – ${formatDay(dashboard.previous.to)}; công nợ, dự án bán hàng và việc cần chú ý tính tại ${formatDay(dashboard.asOf)}.`
            : 'Doanh thu, dự án bán hàng, công nợ và các việc cần chú ý trong phạm vi bạn được xem.'
        }
      />

      <FilterBar
        loose
        aria-label="Kỳ số liệu"
        end={
          <>
            {loadedAt ? <span className={styles.updated}>{loading ? 'Đang tải…' : `Cập nhật ${timeOf(loadedAt)}`}</span> : null}
            <button type="button" className={styles.iconButton} aria-label="Tải lại" title="Tải lại" disabled={loading || !query} onClick={() => void reload()}>
              <RefreshCw size={15} className={loading ? styles.spin : undefined} />
            </button>
          </>
        }
      >
        <ChipGroup aria-label="Kỳ số liệu" options={PERIOD_OPTIONS} value={period} onChange={pickPeriod} />
        {period === 'custom' ? (
          <span className={styles.dateRange}>
            <span className={styles.dateField}>
              <DatePickerInput
                height={32}
                aria-label="Từ ngày"
                value={custom.from}
                max={custom.to}
                onChange={(from) => setCustom((value) => ({ ...value, from: from || undefined }))}
              />
            </span>
            <span className={styles.dateDash} aria-hidden="true">
              –
            </span>
            <span className={styles.dateField}>
              <DatePickerInput
                height={32}
                aria-label="Đến ngày"
                value={custom.to}
                min={custom.from}
                onChange={(to) => setCustom((value) => ({ ...value, to: to || undefined }))}
              />
            </span>
          </span>
        ) : dashboard ? (
          <span className={styles.rangeText}>
            <CalendarRange size={14} aria-hidden="true" />
            {formatDay(dashboard.range.from)} – {formatDay(dashboard.range.to)}
          </span>
        ) : null}
      </FilterBar>

      {period === 'custom' && !query ? <Callout tone="info">Chọn đủ từ ngày và đến ngày để xem số liệu.</Callout> : null}

      {error && dashboard ? (
        <Callout
          tone="danger"
          role="alert"
          title="Không tải lại được số liệu"
          actions={
            <button type="button" className={sales.buttonGhost} onClick={() => void reload()}>
              Thử lại
            </button>
          }
        >
          {error} Đang hiện số liệu của lần tải trước.
        </Callout>
      ) : null}

      {!dashboard ? (
        error ? (
          <Card>
            <ErrorState message={error} onRetry={() => void reload()} />
          </Card>
        ) : query ? (
          <Card>
            <LoadingState lines={6} label="Đang tải số liệu Tổng quan" />
          </Card>
        ) : null
      ) : (
        <>
          <StatGrid aria-label="Chỉ số chính">
            {cards.map((card) => (
              <KpiStat key={card.key} card={card} onOpen={() => navigate(card.view)} />
            ))}
          </StatGrid>

          <div className={styles.grid}>
            <Card
              title="Doanh thu và đơn bán mới"
              subtitle={`Theo ${GRANULARITY_TEXT[dashboard.trend.granularity]} trong kỳ. Rê chuột lên cột để xem số, bấm để mở chi tiết.`}
            >
              {dashboard.kpis.revenue.value || dashboard.kpis.newOrders.value ? (
                <RevenueTrendChart trend={dashboard.trend} onPick={() => navigate(salesView)} />
              ) : (
                <p className={styles.empty}>Chưa có doanh thu hay đơn bán mới trong kỳ.</p>
              )}
            </Card>
            <Card
              title="Dự án bán hàng đang mở"
              subtitle="Giá trị theo giai đoạn. Bấm một giai đoạn để mở danh sách."
              extra={
                <button type="button" className={styles.linkButton} onClick={() => navigate('opportunities')}>
                  Xem tất cả <ArrowRight size={13} aria-hidden="true" />
                </button>
              }
            >
              {dashboard.kpis.pipeline.count ? (
                <>
                  <PipelineBars rows={dashboard.pipeline} onPick={() => navigate('opportunities')} />
                  <div className={styles.pipelineTotal}>
                    <span>
                      {formatCount(dashboard.kpis.pipeline.count)} dự án · theo xác suất <strong>{formatVndCompact(dashboard.kpis.pipeline.weightedValue)}</strong>
                    </span>
                    <span>
                      Tổng <strong>{formatVndCompact(dashboard.kpis.pipeline.value)}</strong>
                    </span>
                  </div>
                </>
              ) : (
                <p className={styles.empty}>Chưa có dự án bán hàng đang mở.</p>
              )}
            </Card>
          </div>

          <div className={styles.gridEven}>
            <Card flush title="Khách hàng doanh thu cao nhất" subtitle="Trong kỳ. Bấm một dòng để mở hồ sơ khách hàng.">
              <DataTable<RankedCustomer>
                tableId="crm.dashboard.top-customers"
                aria-label="Khách hàng doanh thu cao nhất"
                rowKey="customerId"
                columns={dashboard.kpis.profit ? CUSTOMER_COLUMNS : CUSTOMER_COLUMNS.filter((column) => column.dataIndex !== 'profit')}
                rows={topCustomers}
                clientSort
                noun="khách hàng"
                onRowClick={(row) => navigate('customers', row.customerId)}
                empty={{ title: 'Chưa có doanh thu trong kỳ' }}
              />
            </Card>
            <Card flush title="Sản phẩm doanh thu cao nhất" subtitle="Trong kỳ, theo doanh thu chưa VAT.">
              <DataTable<RankedProduct>
                tableId="crm.dashboard.top-products"
                aria-label="Sản phẩm doanh thu cao nhất"
                rowKey="materialId"
                columns={dashboard.kpis.profit ? PRODUCT_COLUMNS : PRODUCT_COLUMNS.filter((column) => column.dataIndex !== 'profit')}
                rows={topProducts}
                clientSort
                noun="sản phẩm"
                empty={{ title: 'Chưa có doanh thu trong kỳ' }}
              />
            </Card>
          </div>

          <h2 className={styles.sectionTitle}>Cần chú ý</h2>
          <div className={styles.attentionGrid}>
            {DASHBOARD_ATTENTION_KINDS.filter((kind) => kind !== 'overdueReceivables' || dashboard.kpis.receivables).map((kind) => (
              <AttentionPanel
                key={kind}
                kind={kind}
                title={
                  kind === 'expiringContracts'
                    ? `${DASHBOARD_ATTENTION_LABELS[kind]} (${dashboard.contractExpiringDays} ngày)`
                    : DASHBOARD_ATTENTION_LABELS[kind]
                }
                list={dashboard.attention[kind]}
                navigate={navigate}
              />
            ))}
          </div>
        </>
      )}
    </div>
  );
}

/** Thẻ chỉ số: giá trị (rút gọn, số đầy đủ ở gợi ý), so với kỳ trước (xanh khi tốt, đỏ khi xấu), dòng phụ. Bấm để mở trang liên quan. */
function KpiStat({ card, onOpen }: { card: DashboardCard; onOpen: () => void }) {
  const deltaClass = card.delta?.tone === 'good' ? styles.deltaGood : card.delta?.tone === 'bad' ? styles.deltaBad : styles.deltaFlat;
  return (
    <Stat
      label={card.label}
      tone={card.danger ? 'danger' : 'neutral'}
      value={<span title={card.title}>{card.value}</span>}
      hint={
        card.delta || card.hint ? (
          <span className={styles.kpiHint}>
            {card.delta ? <span className={deltaClass}>{card.delta.text}</span> : null}
            {card.hint ? <span>{card.hint}</span> : null}
          </span>
        ) : undefined
      }
      onClick={onOpen}
    />
  );
}

/** Một danh sách "Cần chú ý": tối đa 5 mục, mỗi mục mở chi tiết; còn nữa thì có nút mở cả danh sách. */
function AttentionPanel({
  kind,
  title,
  list,
  navigate,
}: {
  kind: DashboardAttentionKind;
  title: string;
  list: DashboardAttentionList;
  navigate: (view: CrmView, sub?: string) => void;
}) {
  const view = ATTENTION_VIEWS[kind];
  const open = (event: MouseEvent<HTMLAnchorElement>, id: string) => {
    // Bấm thường thì chuyển trang trong phân hệ; Ctrl/Cmd + bấm vẫn mở tab mới theo `href`.
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
    event.preventDefault();
    navigate(view, id);
  };
  return (
    <Card
      title={title}
      extra={<span className={list.total ? styles.count : `${styles.count} ${styles.countZero}`}>{formatCount(list.total)}</span>}
    >
      {list.items.length ? (
        <>
          <ul className={styles.attentionList}>
            {list.items.map((item) => (
              <li key={item.id}>
                <a href={item.deepLink} onClick={(event) => open(event, item.id)}>
                  <span className={styles.attentionTitle}>{item.title}</span>
                  <span className={styles.attentionAmount}>{item.amount === null ? '' : formatVndCompact(item.amount)}</span>
                  <span className={styles.attentionSub}>{item.subtitle}</span>
                  <span className={styles.attentionNote}>{item.note}</span>
                </a>
              </li>
            ))}
          </ul>
          {list.total > list.items.length ? (
            <button type="button" className={styles.linkButton} onClick={() => navigate(view)}>
              Xem tất cả {formatCount(list.total)} mục <ArrowRight size={13} aria-hidden="true" />
            </button>
          ) : null}
        </>
      ) : (
        <p className={styles.empty}>{ATTENTION_EMPTY[kind]}</p>
      )}
    </Card>
  );
}
