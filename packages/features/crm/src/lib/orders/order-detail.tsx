'use client';

import {
  PRICE_SOURCE_LABELS,
  RESERVATION_STATUS_LABELS,
  SALES_ORDER_SOURCE_LABELS,
  SALES_ORDER_STATUS_LABELS,
  MATERIAL_MISSING_LABEL,
  inventoryDocumentDeepLink,
  lineWarehouseCode,
  salesOrderStatusLabel,
  type CrmMaterialStock,
  type CrmWarehouseOption,
  type DeliveryLine,
  type DeliveryPlan,
  type RequestIssueAllResult,
  type SalesOrderDetail,
  type SalesOrderLine,
} from '@enterprise-platform/contracts-crm';
import { Popconfirm, SearchableSelect, VnNumberInput, toast } from '@enterprise-platform/shared-ui';
import { DatePickerInput } from '@enterprise-platform/shared-ui/date-picker';
import { Banknote, CalendarClock, CalendarDays, FileText, Lock, PackageCheck, Pencil, Plus, Trash2, Truck, Undo2, XCircle } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { CrmDialog, Field, ReadOnlyPill, StatusPill } from '../components/crm-ui';
import { MaterialPickerDialog } from '../components/material-picker';
import { linePageSize } from '../components/pagination.model';
import { WarehouseSelect } from '../components/warehouse-select';
import {
  deliveryAction,
  errorMessage,
  getOrder,
  loadMaterialStock,
  loadWarehouses,
  orderAction,
  requestIssueAll,
  saveDelivery,
  submitObjectApproval,
  updateOrder,
  withdrawObjectApproval,
  type OrderAction,
} from '../crm-api';
import { approvalBlocksConfirm, ObjectApprovalCard } from '../approval-flows/object-approval-card';
import { CrmReadOnlyScope, readOnlyCapabilities, useCrm } from '../crm-context';
import { DocumentsPanel } from '../documents';
import { RelatedProjectsPanel } from '../contracts/related-projects-panel';
import { usePlacements } from '../contracts/related-projects';
import { OrderCreditCallout, OrderReceivableCard } from '../receivables/order-receivable-panel';
import {
  FULFILLMENT_ACTION_LABELS,
  ORDER_STATUS_TONE,
  canCancelIssue,
  canRequestDelivery,
  canRequestReturn,
  canRequestIssueAll,
  deliveryStatusLabel,
  deliveryStatusTone,
  formatDay,
  formatQuantity,
  issueAllSummary,
  orderActions,
  orderMaterialMissingNotice,
  remainingToPlan,
  warehouseOptions,
} from '../fulfillment.model';
import {
  CHANGE_PRICE_LIST_CONFIRM,
  NO_PRICE_LISTS_TEXT,
  PICK_PRICE_LIST_FIRST,
  PriceListSelect,
  priceListOptions,
  todayInVietnam,
  usePriceLists,
} from '../pricing/price-list-select';
import { formatPercent, priceListDisplayName } from '../pricing/pricing.model';
import { formatMoney } from '../sales.model';
import styles from '../sales.module.scss';
import {
  ActionMenu,
  Card,
  DataTable,
  DetailHeader,
  DetailLayout,
  DetailPage,
  EmptyState,
  ErrorState,
  FormSection,
  IconAction,
  InfoItem,
  InfoList,
  LoadingState,
  MetaItem,
  MoneyCell,
  Callout,
  NUMERIC_COLUMN,
  PersonById,
  Steps,
  TabBar,
  actionsColumn,
  formatDisplayDate,
  type DataColumn,
  type MenuAction,
} from '../ui';
import { deliveryProgress, deliverySteps, orderSteps } from './fulfillment-steps';
import { CancelOrderDialog } from './cancel-order-dialog';
import { HistoryCard, MaterialCell, ProgressBar, ReasonDialog, StepsCard, TotalRow, Totals, canonicalNumber } from './fulfillment-ui';
import local from './fulfillment.module.scss';
import { OrderInfoNote } from './order-info-note';

const ACTION_DONE: Readonly<Record<OrderAction, string>> = {
  confirm: 'Đã xác nhận đơn và giữ hàng ở Kho.',
  cancel: 'Đã huỷ đơn; phần giữ còn lại được nhả.',
  close: 'Đã đóng đơn.',
};

/** Dòng đơn để gửi lại khi thay toàn bộ dòng (đơn Nháp). */
const lineRequest = (line: SalesOrderLine) => ({
  materialId: line.materialId,
  quantity: line.quantity,
  unit: line.unit,
  overrideUnitPrice: line.overrideUnitPrice,
  overrideDiscountPercent: line.overrideDiscountPercent,
  overrideVatRate: line.overrideVatRate ?? null,
  warehouseCode: line.warehouseCode ?? null,
});

type OrderTab = 'lines' | 'deliveries' | 'documents' | 'related';

/** Báo kết quả "Yêu cầu xuất kho toàn bộ": đợt đã gửi, đợt lỗi (bấm lại để gửi lại). */
function reportIssueAll(result: RequestIssueAllResult) {
  const sent = result.requested.length;
  if (!result.failed.length) {
    toast.success(sent ? `Đã gửi Kho ${sent} đợt; thủ kho chọn lô, serial rồi ghi sổ trên màn Kho.` : 'Không còn đợt nào cần gửi Kho.');
    return;
  }
  const failures = result.failed.map((entry) => `${entry.deliveryCode}: ${entry.message}`).join('; ');
  toast.error(
    `${sent ? `Đã gửi Kho ${sent} đợt. ` : ''}${result.failed.length} đợt chưa gửi được (${failures}). Bấm "Yêu cầu xuất kho toàn bộ" để gửi lại.`,
  );
}

/**
 * Chi tiết đơn bán (T4-16): các bước của đơn, dòng hàng (đã giữ, đã lập đợt, đã giao, serial, giá vốn thực tế), các
 * đợt giao (yêu cầu xuất kho, cờ giao trễ), tài liệu; cột phải tóm tắt tổng tiền, tiến độ giao, công nợ, thông tin,
 * ghi chú và nhật ký. Xác nhận (giữ hàng tất cả hoặc không), huỷ (nhả phần giữ còn lại), đóng.
 */
export function OrderDetail({
  orderId,
  onBack,
  onOpenCustomer,
  onOpenContract,
  onOpenQuote,
  onOpenReceivables,
}: {
  orderId: string;
  onBack: () => void;
  onOpenCustomer: (id: string) => void;
  onOpenContract: (id: string) => void;
  onOpenQuote: (id: string) => void;
  onOpenReceivables?: (customerId: string) => void;
}) {
  const { people, canAccessInventory, capabilities: roleCapabilities } = useCrm();
  const [detail, setDetail] = useState<SalesOrderDetail>();
  // Đơn chỉ thấy nhờ phạm vi xem theo nhánh: mọi quyền ghi tắt (máy chủ vẫn chặn 403).
  const capabilities = detail?.readOnly ? readOnlyCapabilities(roleCapabilities) : roleCapabilities;
  const [stock, setStock] = useState<readonly CrmMaterialStock[]>([]);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<OrderTab>('lines');
  // Dự án, công việc đã gắn đơn này (liên kết của Không gian làm việc); ẩn khi người xem không dùng được Dự án.
  const related = usePlacements('crm.order', orderId);
  const [editing, setEditing] = useState(false);
  const [picking, setPicking] = useState(false);
  /** Dòng mất vật tư đang chọn vật tư thay thế. */
  const [replacing, setReplacing] = useState<SalesOrderLine>();
  const [planning, setPlanning] = useState<DeliveryPlan | 'new'>();
  const [reasonFor, setReasonFor] = useState<'cancel' | 'close'>();
  const [confirming, setConfirming] = useState(false);
  const [issuingAll, setIssuingAll] = useState(false);
  const { lists: priceLists, loaded: priceListsLoaded } = usePriceLists();
  /** Bảng giá vừa chọn đang chờ xác nhận (đơn đã có dòng thì giá tính lại). */
  const [pendingPriceList, setPendingPriceList] = useState<string | null>(null);
  const [priceListError, setPriceListError] = useState<string>();
  const [fileCount, setFileCount] = useState<number>();

  const load = useCallback(
    () =>
      getOrder(orderId)
        .then((next) => {
          setDetail(next);
          setError(undefined);
        })
        .catch((cause) => setError(errorMessage(cause, 'Không tải được đơn bán.'))),
    [orderId],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const materialKey = detail?.lines.map((line) => line.materialId).join(',') ?? '';
  useEffect(() => {
    if (!materialKey) return setStock([]);
    // Kho lỗi thì không hiện gợi ý tồn; thao tác khác vẫn chạy.
    loadMaterialStock(materialKey.split(','))
      .then(setStock)
      .catch(() => setStock([]));
  }, [materialKey]);

  async function run(work: () => Promise<SalesOrderDetail>, success?: string): Promise<boolean> {
    setBusy(true);
    try {
      setDetail(await work());
      if (success) toast.success(success);
      return true;
    } catch (cause) {
      toast.error(errorMessage(cause, 'Không thực hiện được thao tác.'));
      return false;
    } finally {
      setBusy(false);
    }
  }

  if (error && !detail) {
    return (
      <DetailPage>
        <DetailHeader backLabel="Đơn bán" onBack={onBack} title="Không mở được đơn bán" />
        <Card>
          <ErrorState message={error} onRetry={() => void load()} />
        </Card>
      </DetailPage>
    );
  }
  if (!detail) {
    return (
      <DetailPage>
        <Card>
          <LoadingState lines={6} label="Đang tải đơn bán" />
        </Card>
      </DetailPage>
    );
  }

  /** Trình duyệt, thu hồi: lỗi ném ra để hộp xác nhận giữ mở. */
  async function decideApproval(work: () => Promise<SalesOrderDetail>, success: string) {
    setBusy(true);
    try {
      setDetail(await work());
      toast.success(success);
    } catch (cause) {
      throw new Error(errorMessage(cause, 'Không thực hiện được thao tác.'));
    } finally {
      setBusy(false);
    }
  }

  const order = detail;
  const actions = orderActions(order, capabilities);
  const canEdit = actions.includes('edit');
  const linesEditable = canEdit && order.source !== 'QUOTE';
  const canWrite = capabilities.isTenantAdmin || capabilities.canWriteOrder;
  const priceDate = order.priceDate ?? todayInVietnam();
  const chosenPriceList = order.priceListId ? { id: order.priceListId, code: order.priceListCode, name: order.priceListName, status: order.priceListStatus } : null;
  /** Lưu bảng giá ngay; ô chọn đọc theo đơn đã lưu nên lỗi thì tự quay về bảng cũ. */
  const applyPriceList = async (next: string) => {
    setPriceListError(undefined);
    setBusy(true);
    try {
      setDetail(await updateOrder(order.id, { revision: order.revision, priceListId: next || null }));
      toast.success(order.lines.length ? 'Đã đổi bảng giá và tính lại giá các dòng.' : 'Đã chọn bảng giá.');
    } catch (cause) {
      const message = errorMessage(cause, 'Không đổi được bảng giá.');
      setPriceListError(message);
      toast.error(message);
    } finally {
      setBusy(false);
    }
  };
  const choosePriceList = (next: string) => {
    if (next === (order.priceListId ?? '')) return;
    if (order.lines.length) setPendingPriceList(next);
    else void applyPriceList(next);
  };
  const act = (action: OrderAction, reason?: string) => run(() => orderAction(order.id, action, { revision: order.revision, reason }), ACTION_DONE[action]);

  const lineWarehouse = (row: SalesOrderLine) => row.warehouseCode ?? order.warehouseCode ?? '';
  const lineColumns: DataColumn<SalesOrderLine>[] = [
    { title: '#', dataIndex: 'lineNo', width: 56, ...NUMERIC_COLUMN },
    {
      title: 'Mặt hàng',
      key: 'material',
      width: 260,
      sortValue: (row) => row.materialName,
      render: (_: unknown, row) => (
        <MaterialCell
          code={row.materialCode}
          name={row.materialName}
          kind={row.materialKind}
          missing={row.materialMissing === true}
          recreated={row.materialCodeInKho === true}
          onReplace={linesEditable ? () => setReplacing(row) : undefined}
          replaceDisabled={busy}
        />
      ),
    },
    {
      title: 'Số lượng',
      dataIndex: 'quantity',
      width: 110,
      ...NUMERIC_COLUMN,
      render: (_: unknown, row) => `${formatQuantity(row.quantity)} ${row.unit}`,
    },
    {
      // Kho giữ hàng của dòng (D3-37): đổi được khi đơn còn Nháp (kể cả đơn từ báo giá), không tính lại giá.
      title: 'Kho giữ hàng',
      key: 'warehouse',
      width: 240,
      sortValue: (row) => (row.materialKind === 'SERVICE' ? '' : lineWarehouse(row)),
      render: (_: unknown, row) =>
        row.materialKind === 'SERVICE' ? (
          <span className={local.sub}>Không giữ</span>
        ) : canEdit ? (
          <WarehouseSelect
            value={row.warehouseCode}
            height={32}
            ariaLabel={`Kho dòng ${row.lineNo}`}
            placeholder={order.warehouseCode ? `Theo đơn (${order.warehouseCode})` : 'Chọn kho'}
            stock={stock.find((item) => item.materialId === row.materialId)?.byWarehouse}
            disabled={busy}
            onChange={(code) =>
              void run(() => updateOrder(order.id, { revision: order.revision, lineWarehouses: [{ lineId: row.id, warehouseCode: code }] }), 'Đã đổi kho của dòng.')
            }
          />
        ) : row.warehouseCode ? (
          <span className={styles.mono}>{row.warehouseCode}</span>
        ) : order.warehouseCode ? (
          <span className={local.sub}>{order.warehouseCode} (theo đơn)</span>
        ) : (
          <span className={local.sub}>Chưa chọn</span>
        ),
    },
    {
      title: 'Nguồn giá',
      dataIndex: 'priceSource',
      width: 160,
      sortValue: (row) => PRICE_SOURCE_LABELS[row.priceSource],
      render: (_: unknown, row) => <span className={local.stack}>{PRICE_SOURCE_LABELS[row.priceSource]}{row.priceReferenceCode ? <span className={local.sub}>{row.priceReferenceCode}</span> : null}</span>,
    },
    { title: 'Chiết khấu', dataIndex: 'discountPercent', width: 100, ...NUMERIC_COLUMN, render: (value: number) => formatPercent(value) },
    { title: 'Đơn giá', dataIndex: 'unitPrice', width: 130, ...NUMERIC_COLUMN, render: (value: number) => <MoneyCell value={value} /> },
    { title: 'Thành tiền', dataIndex: 'lineAmount', width: 140, ...NUMERIC_COLUMN, render: (value: number) => <MoneyCell value={value} /> },
    {
      title: 'VAT',
      dataIndex: 'vatRate',
      width: 110,
      ...NUMERIC_COLUMN,
      render: (value: number, row) => (
        <span className={local.stack}>
          {formatPercent(value)}
          {row.overrideVatRate != null ? <span className={local.sub}>sửa tay</span> : null}
        </span>
      ),
    },
    {
      title: 'Giữ hàng',
      key: 'reservation',
      width: 170,
      sortValue: (row) => (row.materialKind === 'SERVICE' ? undefined : row.reservedQuantity),
      render: (_: unknown, row) =>
        row.materialKind === 'SERVICE' ? (
          <span className={local.sub}>Không giữ</span>
        ) : row.reservationStatus ? (
          <span className={local.inline}>
            {formatQuantity(row.reservedQuantity)}
            <StatusPill tone={row.reservationStatus === 'HELD' ? 'success' : row.reservationStatus === 'EXPIRED' ? 'danger' : 'neutral'}>
              {RESERVATION_STATUS_LABELS[row.reservationStatus]}
              {row.reservationSource === 'CONTRACT' ? ' (hợp đồng)' : ''}
            </StatusPill>
          </span>
        ) : (
          <span className={local.sub}>Chưa giữ</span>
        ),
    },
    { title: 'Đã lập đợt', dataIndex: 'plannedQuantity', width: 110, ...NUMERIC_COLUMN, render: (value: number) => formatQuantity(value) },
    {
      title: 'Đã giao',
      dataIndex: 'deliveredQuantity',
      width: 100,
      ...NUMERIC_COLUMN,
      render: (value: number, row) => <span className={value > 0 && value < row.quantity ? local.danger : undefined}>{formatQuantity(value)}</span>,
    },
    {
      title: 'Giá vốn thực tế',
      dataIndex: 'actualCost',
      width: 140,
      ...NUMERIC_COLUMN,
      render: (value: number, row) => <MoneyCell value={row.deliveredQuantity ? value : null} />,
    },
    {
      title: 'Serial đã giao',
      key: 'serials',
      width: 200,
      sortValue: (row) => row.serials[0],
      render: (_: unknown, row) => (row.serials.length ? <span className={local.serials}>{row.serials.join(', ')}</span> : <span className={local.sub}>—</span>),
    },
    ...(linesEditable
      ? [
          actionsColumn<SalesOrderLine>(
            (row) => (
              <IconAction
                label="Bỏ dòng"
                icon={<Trash2 size={15} />}
                danger
                disabled={busy}
                confirm={{
                  title: 'Bỏ dòng này?',
                  description: 'Thay dòng của đơn Nháp sẽ bỏ các đợt giao đã lập.',
                  okText: 'Bỏ dòng',
                  onConfirm: () =>
                    run(
                      () => updateOrder(order.id, { revision: order.revision, lines: order.lines.filter((line) => line.id !== row.id).map(lineRequest) }),
                      'Đã bỏ dòng.',
                    ).then(() => undefined),
                }}
              />
            ),
            64,
          ),
        ]
      : []),
  ];

  const warehouses = [...new Set(stock.flatMap((item) => item.byWarehouse.map((entry) => entry.warehouseCode)))].sort();
  const stockNote = stock
    .filter((item) => item.kind !== 'SERVICE')
    .map((item) => `${item.materialCode} (${item.byWarehouse.map((entry) => `${entry.warehouseCode}: ${formatQuantity(entry.available)}`).join(', ') || 'hết'})`)
    .join('; ');
  const missingNotice = orderMaterialMissingNotice(order, linesEditable, canWrite);
  const progress = deliveryProgress(order.lines);
  const hasStockLines = order.lines.some((line) => line.materialKind !== 'SERVICE');
  const menu: MenuAction[] = [
    ...(actions.includes('close') ? [{ key: 'close', label: 'Đóng đơn (Hoàn tất)', icon: <Lock size={15} />, disabled: busy, onClick: () => setReasonFor('close') }] : []),
    ...(actions.includes('cancel')
      ? [{ key: 'cancel', label: 'Huỷ đơn', icon: <XCircle size={15} />, danger: true, divider: actions.includes('close'), disabled: busy, onClick: () => setReasonFor('cancel') }]
      : []),
  ];

  return (
    <CrmReadOnlyScope readOnly={order.readOnly}>
    <DetailPage>
      <DetailHeader
        backLabel="Đơn bán"
        onBack={onBack}
        code={order.code}
        status={
          <>
            <StatusPill tone={ORDER_STATUS_TONE[order.status]}>{salesOrderStatusLabel(order.status, order.anyDelivered ?? progress.delivered > 0)}</StatusPill>
            {order.readOnly ? <ReadOnlyPill /> : null}
          </>
        }
        eyebrow={order.late ? <StatusPill tone="danger">Giao trễ</StatusPill> : undefined}
        title={
          <button type="button" className={local.titleLink} title="Mở hồ sơ khách hàng" onClick={() => onOpenCustomer(order.customerId)}>
            {order.customerName}
          </button>
        }
        meta={
          <>
            <MetaItem icon={<FileText size={14} />} title="Nguồn">
              {SALES_ORDER_SOURCE_LABELS[order.source]}
              {order.contractId ? (
                <>
                  {' · '}
                  <button type="button" className={styles.linkButton} onClick={() => onOpenContract(order.contractId as string)}>
                    Mở hợp đồng
                  </button>
                </>
              ) : null}
              {order.quoteId ? (
                <>
                  {' · '}
                  <button type="button" className={styles.linkButton} onClick={() => onOpenQuote(order.quoteId as string)}>
                    Mở báo giá
                  </button>
                </>
              ) : null}
            </MetaItem>
            <MetaItem icon={<CalendarDays size={14} />} title="Ngày đơn">
              Ngày đơn {formatDay(order.orderDate)}
            </MetaItem>
            <MetaItem icon={<CalendarClock size={14} />} title="Giao dự kiến">
              {order.expectedDeliveryDate ? `Giao dự kiến ${formatDay(order.expectedDeliveryDate)}` : 'Chưa đặt ngày giao'}
            </MetaItem>
            <MetaItem icon={<Banknote size={14} />} title="Tổng cộng">
              {formatMoney(order.totals.totalAmount)}
            </MetaItem>
          </>
        }
        actions={
          actions.length ? (
            <>
              {canEdit ? (
                <button type="button" className={styles.buttonGhost} disabled={busy} onClick={() => setEditing(true)}>
                  <Pencil size={14} /> Sửa thông tin giao
                </button>
              ) : null}
              {actions.includes('plan') ? (
                <button
                  type="button"
                  className={styles.buttonGhost}
                  disabled={busy || !order.lines.length}
                  title={order.lines.length ? undefined : 'Đơn chưa có dòng hàng'}
                  onClick={() => setPlanning('new')}
                >
                  <Truck size={14} /> Thêm đợt giao
                </button>
              ) : null}
              <ActionMenu actions={menu} />
              {actions.includes('confirm') && !approvalBlocksConfirm(order.approval) ? (
                <button type="button" className={styles.buttonPrimary} disabled={busy} onClick={() => setConfirming(true)}>
                  Xác nhận đơn
                </button>
              ) : null}
              {canWrite && canRequestIssueAll(order) ? (
                <button type="button" className={styles.buttonPrimary} disabled={busy} onClick={() => setIssuingAll(true)}>
                  <PackageCheck size={14} /> Yêu cầu xuất kho toàn bộ
                </button>
              ) : null}
            </>
          ) : null
        }
      />

      <StepsCard steps={orderSteps(order)} aria-label="Các bước của đơn" />
      <ObjectApprovalCard
        kind="ORDER"
        id={order.id}
        approval={order.approval}
        canWrite={canWrite && order.status === 'DRAFT'}
        busy={busy}
        onSubmit={() => decideApproval(() => submitObjectApproval('ORDER', order.id) as Promise<SalesOrderDetail>, 'Đã trình duyệt đơn.')}
        onWithdraw={() => decideApproval(() => withdrawObjectApproval('ORDER', order.id) as Promise<SalesOrderDetail>, 'Đã thu hồi lần trình duyệt.')}
      />
      <OrderCreditCallout detail={order} onDecided={setDetail} />
      {missingNotice ? (
        <Callout tone="danger" title={MATERIAL_MISSING_LABEL} role="alert">
          <p>{missingNotice.text}</p>
          <p className={local.sub}>{missingNotice.lines.join(' · ')}</p>
          {missingNotice.help ? <p>{missingNotice.help}</p> : null}
        </Callout>
      ) : null}
      {order.quantityWarnings?.length ? (
        <Callout tone="warning" title="Số lượng vượt hợp đồng" role="status">
          <ul className={local.warningList}>
            {order.quantityWarnings.map((text) => (
              <li key={text}>{text}</li>
            ))}
          </ul>
        </Callout>
      ) : null}

      <DetailLayout
        main={
          <>
            <TabBar<OrderTab>
              aria-label="Nội dung đơn bán"
              value={tab}
              onChange={setTab}
              tabs={[
                { id: 'lines', label: 'Dòng hàng', count: order.lines.length },
                { id: 'deliveries', label: 'Giao hàng', count: order.deliveries.length },
                // Tài liệu chưa mở theo phạm vi xem theo nhánh: đơn chỉ xem thì ẩn.
                { id: 'documents', label: 'Tài liệu', count: fileCount, hidden: order.readOnly === true },
                {
                  id: 'related',
                  label: 'Dự án liên quan',
                  count: related.placements.state === 'ready' ? related.placements.items.length : undefined,
                  hidden: related.placements.state === 'hidden',
                },
              ]}
            />
            {tab === 'lines' ? (
              <div role="tabpanel" aria-label="Dòng hàng của đơn">
                <Card flush aria-label="Bảng dòng hàng">
                  {linesEditable ? (
                    <div className={local.tableTools}>
                      <div className={local.toolsField}>
                        <Field
                          label="Bảng giá"
                          required
                          error={priceListError}
                          hint={
                            priceListsLoaded && !priceListOptions(priceLists, priceDate, chosenPriceList).length
                              ? NO_PRICE_LISTS_TEXT
                              : order.priceListId
                                ? undefined
                                : PICK_PRICE_LIST_FIRST
                          }
                        >
                          <PriceListSelect lists={priceLists} date={priceDate} value={order.priceListId ?? ''} current={chosenPriceList} disabled={busy} onChange={choosePriceList} />
                        </Field>
                      </div>
                      <div className={local.tableToolsEnd}>
                        <button
                          type="button"
                          className={styles.buttonPrimary}
                          disabled={busy || !order.priceListId}
                          title={order.priceListId ? undefined : PICK_PRICE_LIST_FIRST}
                          onClick={() => setPicking(true)}
                        >
                          <Plus size={14} /> Thêm dòng
                        </button>
                      </div>
                    </div>
                  ) : null}
                  <DataTable<SalesOrderLine>
                    tableId="crm.order.lines"
                    aria-label="Bảng dòng đơn"
                    rowKey="id"
                    columns={lineColumns}
                    rows={order.lines}
                    clientSort
                    clientPageSize={linePageSize(order.lines.length)}
                    noun="dòng"
                    empty={{
                      title: 'Chưa có dòng nào',
                      description: linesEditable ? 'Chọn bảng giá rồi bấm "Thêm dòng" để chọn mặt hàng.' : undefined,
                    }}
                  />
                  {stock.some((item) => item.byWarehouse.length) ? <div className={local.tableNote}>Tồn khả dụng theo kho: {stockNote}</div> : null}
                </Card>
              </div>
            ) : tab === 'deliveries' ? (
              <div role="tabpanel" aria-label="Kế hoạch giao" className={local.deliveryList}>
                {order.deliveries.length ? (
                  order.deliveries.map((delivery) => (
                    <DeliveryCard
                      key={delivery.id}
                      delivery={delivery}
                      busy={busy}
                      canWrite={actions.includes('plan') || canRequestDelivery(order, delivery)}
                      canRequest={canRequestDelivery(order, delivery) && canWrite}
                      canCancelIssue={canCancelIssue(order, delivery) && canWrite}
                      canRequestReturn={canRequestReturn(order, delivery, capabilities)}
                      canAccessInventory={canAccessInventory === true}
                      onRequestReturn={() =>
                        run(
                          () => deliveryAction(order.id, delivery.id, 'request-return', { revision: order.revision }),
                          'Đã yêu cầu Kho nhập trả phần còn lại; thủ kho ghi sổ phiếu nhập trả trên màn Kho.',
                        )
                      }
                      onEdit={() => setPlanning(delivery)}
                      onCancelIssue={() =>
                        run(
                          () => deliveryAction(order.id, delivery.id, 'cancel-issue', { revision: order.revision }),
                          'Đã huỷ yêu cầu xuất ở Kho; đợt về Kế hoạch.',
                        )
                      }
                      onCancel={() => run(() => deliveryAction(order.id, delivery.id, 'cancel', { revision: order.revision }), 'Đã bỏ đợt giao.')}
                      onRequest={() =>
                        run(
                          () => deliveryAction(order.id, delivery.id, 'request-issue', { revision: order.revision }),
                          'Đã tạo yêu cầu xuất kho; thủ kho chọn lô, serial rồi ghi sổ trên màn Kho.',
                        )
                      }
                    />
                  ))
                ) : (
                  <Card>
                    <EmptyState
                      title="Chưa có đợt giao nào"
                      icon={<Truck size={22} />}
                      action={
                        actions.includes('plan') && order.lines.length ? (
                          <button type="button" className={styles.buttonPrimary} disabled={busy} onClick={() => setPlanning('new')}>
                            <Plus size={14} /> Thêm đợt giao
                          </button>
                        ) : undefined
                      }
                    />
                  </Card>
                )}
              </div>
            ) : tab === 'related' ? (
              <div role="tabpanel" aria-label="Dự án liên quan của đơn">
                <RelatedProjectsPanel kind="crm.order" contractId={order.id} placements={related.placements} onReload={related.reload} />
              </div>
            ) : order.readOnly ? null : (
              <div role="tabpanel" aria-label="Tài liệu của đơn">
                <DocumentsPanel entityType="sales_order" entityId={order.id} onCountChange={setFileCount} />
              </div>
            )}
          </>
        }
        aside={
          <>
            <Card title="Tổng tiền">
              <Totals aria-label="Tổng tiền đơn">
                {order.totals.discountAmount ? (
                  <>
                    <TotalRow label="Tiền hàng trước chiết khấu">{formatMoney(order.totals.grossAmount)}</TotalRow>
                    <TotalRow label="Chiết khấu">−{formatMoney(order.totals.discountAmount)}</TotalRow>
                  </>
                ) : null}
                <TotalRow label="Tiền hàng sau chiết khấu">{formatMoney(order.totals.netAmount)}</TotalRow>
                {order.totals.shippingAmount ? <TotalRow label="Phí vận chuyển">{formatMoney(order.totals.shippingAmount)}</TotalRow> : null}
                <TotalRow label="Thuế VAT">{formatMoney(order.totals.vatAmount)}</TotalRow>
                <TotalRow label="Tổng cộng" grand>
                  {formatMoney(order.totals.totalAmount)}
                </TotalRow>
              </Totals>
            </Card>
            {hasStockLines ? (
              <Card title="Tiến độ giao" icon={<Truck size={15} />}>
                <ProgressBar
                  percent={progress.percent}
                  label={`Đã giao ${formatQuantity(progress.delivered)} / ${formatQuantity(progress.ordered)}`}
                  value={`${progress.percent}%`}
                />
                <span className={local.sub}>
                  Đã lập đợt {formatQuantity(progress.planned)} / {formatQuantity(progress.ordered)} · {order.deliveries.filter((item) => item.status !== 'CANCELLED').length} đợt
                </span>
              </Card>
            ) : null}
            <OrderReceivableCard detail={order} onOpenReceivables={onOpenReceivables} />
            <Card title="Thông tin">
              <InfoList columns={1}>
                <InfoItem label="Người phụ trách">
                  <PersonById people={people} userId={order.ownerUserId} />
                </InfoItem>
                {linesEditable ? null : (
                  <InfoItem label="Bảng giá">
                    {order.priceListName ? (
                      <>
                        {priceListDisplayName(order.priceListName, order.priceListStatus)}{' '}
                        {order.priceListCode ? <span className={styles.mono}>{order.priceListCode}</span> : null}
                      </>
                    ) : (
                      <span className={local.sub}>Chưa chọn</span>
                    )}
                  </InfoItem>
                )}
                <InfoItem label="Kho giữ hàng mặc định">{order.warehouseCode}</InfoItem>
                {order.reservationExpiresAt ? <InfoItem label="Hạn giữ hàng">{formatDisplayDate(order.reservationExpiresAt, true)}</InfoItem> : null}
                <InfoItem label="Địa chỉ giao">{order.deliveryAddress}</InfoItem>
                {order.cancelReason ? <InfoItem label="Lý do huỷ">{order.cancelReason}</InfoItem> : null}
                {order.closeReason ? <InfoItem label="Lý do đóng">{order.closeReason}</InfoItem> : null}
                <InfoItem label="Ghi chú">{order.note ? <p className={local.prewrap}>{order.note}</p> : undefined}</InfoItem>
              </InfoList>
            </Card>
            <OrderInfoNote order={order} canEdit={canWrite} onSaved={setDetail} />
            <HistoryCard entries={order.history} actionLabels={FULFILLMENT_ACTION_LABELS} statusLabels={SALES_ORDER_STATUS_LABELS} />
          </>
        }
      />

      {editing ? (
        <OrderHeaderDialog
          order={order}
          warehouses={warehouses}
          onClose={() => setEditing(false)}
          onSave={async (patch) => {
            if (await run(() => updateOrder(order.id, { revision: order.revision, ...patch }), 'Đã lưu.')) setEditing(false);
          }}
        />
      ) : null}
      {pendingPriceList !== null ? (
        <CrmDialog
          open
          title="Đổi bảng giá?"
          submitLabel="Đồng ý"
          cancelLabel="Huỷ"
          onClose={() => setPendingPriceList(null)}
          onSubmit={() => {
            const next = pendingPriceList;
            setPendingPriceList(null);
            void applyPriceList(next);
          }}
        >
          <p className={styles.muted}>{CHANGE_PRICE_LIST_CONFIRM}</p>
        </CrmDialog>
      ) : null}
      {picking ? (
        <MaterialPickerDialog
          title="Thêm dòng đơn"
          // Đơn từ hợp đồng lập theo báo giá dùng đúng giá và thuế suất đã báo: không có ô sửa tay.
          withOverridePrice={!order.contractFromQuote}
          onClose={() => setPicking(false)}
          onPick={async (picked) => {
            const done = await run(
              () =>
                updateOrder(order.id, {
                  revision: order.revision,
                  lines: [
                    ...order.lines.map(lineRequest),
                    {
                      materialId: picked.material.id,
                      quantity: picked.quantity ?? 1,
                      overrideUnitPrice: picked.unitPrice,
                      overrideVatRate: picked.overrideVatRate,
                    },
                  ],
                }),
              'Đã thêm dòng; giá tính theo bảng giá, chính sách như báo giá.',
            );
            if (done) setPicking(false);
          }}
        />
      ) : null}
      {replacing ? (
        <MaterialPickerDialog
          title={`Đổi vật tư dòng ${replacing.lineNo}`}
          subtitle={`Chọn vật tư thay cho ${replacing.materialCode} (đã bị xoá khỏi Kho). Số lượng và đơn giá ghi đè của dòng cũ được điền sẵn; sửa hoặc xoá nếu không muốn giữ.`}
          submitLabel="Đổi vật tư"
          withOverridePrice={!order.contractFromQuote}
          initial={{
            search: replacing.materialCodeInKho ? replacing.materialCode : undefined,
            quantity: replacing.quantity,
            overridePrice: replacing.overrideUnitPrice,
            overrideVat: replacing.overrideVatRate,
          }}
          onClose={() => setReplacing(undefined)}
          onPick={async (picked) => {
            const target = replacing;
            const done = await run(
              () =>
                updateOrder(order.id, {
                  revision: order.revision,
                  lines: order.lines.map((line) =>
                    line.id !== target.id
                      ? lineRequest(line)
                      : {
                          ...lineRequest(line),
                          materialId: picked.material.id,
                          quantity: picked.quantity ?? line.quantity,
                          unit: picked.material.unit,
                          overrideUnitPrice: picked.unitPrice,
                          // Ghi đè đơn giá và chiết khấu không đi cùng nhau.
                          overrideDiscountPercent: picked.unitPrice === null ? line.overrideDiscountPercent : null,
                          overrideVatRate: picked.overrideVatRate,
                          warehouseCode: picked.material.kind === 'SERVICE' ? null : line.warehouseCode ?? null,
                        },
                  ),
                }),
              `Đã đổi vật tư dòng ${target.lineNo} sang ${picked.material.code}; giá tính lại theo bảng giá.`,
            );
            if (done) setReplacing(undefined);
          }}
        />
      ) : null}
      {confirming ? (
        <ConfirmOrderDialog
          order={order}
          onClose={() => setConfirming(false)}
          onConfirmed={(next) => {
            setDetail(next);
            setConfirming(false);
          }}
          onIssued={(result) => {
            setDetail(result.order);
            setTab('deliveries');
          }}
        />
      ) : null}
      {issuingAll ? (
        <IssueAllDialog
          order={order}
          onClose={() => setIssuingAll(false)}
          onDone={(result) => {
            setDetail(result.order);
            setIssuingAll(false);
            setTab('deliveries');
            reportIssueAll(result);
          }}
        />
      ) : null}
      {planning ? (
        <DeliveryDialog
          order={order}
          stock={stock}
          delivery={planning === 'new' ? undefined : planning}
          onClose={() => setPlanning(undefined)}
          onSave={async (body) => {
            const done = await run(() => saveDelivery(order.id, planning === 'new' ? null : planning.id, { revision: order.revision, ...body }), 'Đã lưu đợt giao.');
            if (done) {
              setPlanning(undefined);
              setTab('deliveries');
            }
          }}
        />
      ) : null}
      {reasonFor === 'cancel' ? (
        <CancelOrderDialog
          order={order}
          onClose={() => setReasonFor(undefined)}
          onDone={(next, message) => {
            setDetail(next);
            setReasonFor(undefined);
            toast.success(message);
          }}
        />
      ) : reasonFor === 'close' ? (
        <ReasonDialog
          title="Đóng đơn (Hoàn tất)"
          subtitle={`${order.code} · ${order.customerName}`}
          label="Lý do đóng tay (ví dụ: xoá nợ bằng điều chỉnh)"
          submitLabel="Đóng đơn"
          onClose={() => setReasonFor(undefined)}
          onConfirm={async (reason) => {
            if (await act('close', reason)) setReasonFor(undefined);
          }}
        />
      ) : null}
    </DetailPage>
    </CrmReadOnlyScope>
  );
}

function DeliveryCard({
  delivery,
  busy,
  canWrite,
  canRequest,
  canCancelIssue: cancellable,
  canRequestReturn: returnable,
  canAccessInventory,
  onEdit,
  onCancel,
  onRequest,
  onCancelIssue,
  onRequestReturn,
}: {
  delivery: DeliveryPlan;
  busy: boolean;
  canWrite: boolean;
  canRequest: boolean;
  canCancelIssue: boolean;
  /** Đơn đã huỷ, đợt còn hàng ở phía khách, quản lý kinh doanh: "Yêu cầu nhập trả phần còn lại". */
  canRequestReturn: boolean;
  /** Người dùng vào được Kho: mã chứng từ thành link mở chứng từ trên màn Kho. */
  canAccessInventory: boolean;
  onEdit: () => void;
  onCancel: () => Promise<boolean>;
  onRequest: () => Promise<boolean>;
  onCancelIssue: () => Promise<boolean>;
  onRequestReturn: () => Promise<boolean>;
}) {
  const documentLink = (id: string | null | undefined, code: string) =>
    canAccessInventory && id ? (
      <a className={styles.linkButton} href={inventoryDocumentDeepLink(id)} target="_blank" rel="noreferrer" title="Mở chứng từ trên màn Kho">
        {code}
      </a>
    ) : (
      <span className={styles.mono}>{code}</span>
    );
  const columns: DataColumn<DeliveryLine>[] = [
    { title: 'Dòng', dataIndex: 'lineNo', width: 64, ...NUMERIC_COLUMN },
    {
      title: 'Mặt hàng',
      key: 'material',
      width: 260,
      sortValue: (row) => row.materialName,
      render: (_: unknown, row) => (
        <MaterialCell code={row.materialCode} name={row.materialName} kind={row.materialKind} extra={row.materialKind === 'SERVICE' ? 'không xuất kho' : undefined} />
      ),
    },
    {
      title: 'Dự kiến',
      dataIndex: 'plannedQuantity',
      width: 120,
      ...NUMERIC_COLUMN,
      render: (_: unknown, row) => `${formatQuantity(row.plannedQuantity)} ${row.unit}`,
    },
    {
      title: 'Đã giao',
      dataIndex: 'deliveredQuantity',
      width: 110,
      ...NUMERIC_COLUMN,
      render: (value: number, row) => <span className={value > 0 && value < row.plannedQuantity ? local.danger : undefined}>{formatQuantity(value)}</span>,
    },
    {
      title: 'Giá vốn thực tế',
      dataIndex: 'actualCost',
      width: 140,
      ...NUMERIC_COLUMN,
      render: (value: number, row) => <MoneyCell value={row.deliveredQuantity ? value : null} />,
    },
    {
      title: 'Serial',
      key: 'serials',
      width: 220,
      sortValue: (row) => row.serials[0],
      render: (_: unknown, row) => (row.serials.length ? <span className={local.serials}>{row.serials.join(', ')}</span> : <span className={local.sub}>—</span>),
    },
  ];
  const editable = delivery.status === 'PLANNED' && canWrite;
  return (
    <Card flush aria-label={`Đợt giao ${delivery.code}`}>
      <div className={local.deliveryHead}>
        <span className={local.deliveryCode}>{delivery.code}</span>
        <StatusPill tone={deliveryStatusTone(delivery)}>{deliveryStatusLabel(delivery)}</StatusPill>
        {delivery.late ? <StatusPill tone="danger">Giao trễ</StatusPill> : null}
        <span className={local.deliveryMeta}>
          Ngày {formatDay(delivery.plannedDate)} · kho {delivery.warehouseCode ?? 'theo kho giữ hàng của dòng'}
          {delivery.address ? ` · ${delivery.address}` : ''}
          {delivery.issueDocumentCode ? (
            <>
              {' · chứng từ '}
              {documentLink(delivery.issueDocumentId, delivery.issueDocumentCode)}
            </>
          ) : null}
          {delivery.returnDocumentCode ? (
            <>
              {' · phiếu nhập trả '}
              {documentLink(delivery.returnDocumentId, delivery.returnDocumentCode)}
            </>
          ) : null}
        </span>
        <span className={local.deliveryActions}>
          {editable ? (
            <>
              <IconAction label="Sửa đợt giao" icon={<Pencil size={15} />} disabled={busy} onClick={onEdit} />
              <IconAction
                label="Bỏ đợt giao"
                icon={<Trash2 size={15} />}
                danger
                disabled={busy}
                confirm={{ title: 'Bỏ đợt giao này?', description: 'Số lượng của đợt được trả lại để lập đợt khác.', okText: 'Bỏ đợt', onConfirm: () => onCancel().then(() => undefined) }}
              />
            </>
          ) : null}
          {cancellable ? (
            <Popconfirm
              title="Huỷ yêu cầu xuất?"
              description="Chứng từ xuất nháp ở Kho bị huỷ, đợt về Kế hoạch để sửa hoặc yêu cầu xuất lại. Kho đã ghi sổ thì không huỷ được."
              okText="Huỷ yêu cầu xuất"
              cancelText="Không"
              onConfirm={() => onCancelIssue().then(() => undefined)}
            >
              <button type="button" className={styles.buttonGhost} disabled={busy}>
                <Undo2 size={14} /> Huỷ yêu cầu xuất
              </button>
            </Popconfirm>
          ) : null}
          {returnable ? (
            <Popconfirm
              title="Yêu cầu nhập trả phần còn lại?"
              description="Kho lập phiếu nhập trả nháp cho số hàng đợt này còn ở phía khách; thủ kho sửa số lượng, kho nhận rồi ghi sổ."
              okText="Yêu cầu nhập trả"
              cancelText="Không"
              onConfirm={() => onRequestReturn().then(() => undefined)}
            >
              <button type="button" className={styles.buttonGhost} disabled={busy}>
                <Undo2 size={14} /> Yêu cầu nhập trả phần còn lại
              </button>
            </Popconfirm>
          ) : null}
          {canRequest ? (
            <Popconfirm
              title="Yêu cầu xuất kho?"
              description="Kho nhận chứng từ xuất nháp theo đơn bán cho các dòng hàng tồn kho của đợt; dòng dịch vụ không gửi Kho."
              okText="Yêu cầu xuất"
              cancelText="Huỷ"
              onConfirm={() => onRequest().then(() => undefined)}
            >
              <button type="button" className={styles.buttonPrimary} disabled={busy}>
                Yêu cầu xuất kho
              </button>
            </Popconfirm>
          ) : null}
        </span>
      </div>
      <div className={local.deliverySteps}>
        <Steps steps={deliverySteps(delivery)} aria-label={`Các bước đợt ${delivery.code}`} />
      </div>
      {delivery.status === 'PLANNED' && delivery.lastIssueCancel ? (
        <div className={local.issueNote} role="note">
          {delivery.lastIssueCancel.by === 'INVENTORY' ? 'Kho đã huỷ' : 'Đã rút'} yêu cầu xuất
          {delivery.lastIssueCancel.documentCode ? ` ${delivery.lastIssueCancel.documentCode}` : ''} lúc {formatDisplayDate(delivery.lastIssueCancel.at, true)}
          {delivery.lastIssueCancel.reason ? ` (${delivery.lastIssueCancel.reason})` : ''}. Sửa đợt nếu cần rồi yêu cầu xuất lại.
        </div>
      ) : null}
      {deliveryReturnNote(delivery) ? (
        <div className={local.issueNote} role="note" aria-label={`Nhập trả đợt ${delivery.code}`}>
          {deliveryReturnNote(delivery)}
        </div>
      ) : null}
      <DataTable<DeliveryLine> tableId="crm.order.delivery-lines" aria-label={`Dòng của đợt ${delivery.code}`} rowKey="id" columns={columns} rows={delivery.lines} clientSort clientPageSize={linePageSize(delivery.lines.length)} noun="dòng" />
      {delivery.note ? <div className={local.tableNote}>Ghi chú: {delivery.note}</div> : null}
    </Card>
  );
}

/** Ghi chú nhập trả dưới thẻ đợt (đơn huỷ sau khi đã xuất). */
function deliveryReturnNote(delivery: DeliveryPlan): string | null {
  const code = delivery.returnDocumentCode ? ` ${delivery.returnDocumentCode}` : '';
  switch (delivery.returnStatus) {
    case 'REQUESTED':
      return delivery.returnDocumentCode
        ? `Kho đã lập phiếu nhập trả nháp${code}; số đã giao giảm khi thủ kho ghi sổ.`
        : 'Đã yêu cầu Kho lập phiếu nhập trả nháp; đang chờ Kho.';
    case 'POSTED':
      return delivery.status === 'REVERSED'
        ? `Kho đã nhập trả đủ hàng của đợt (phiếu${code}).`
        : `Kho đã nhập trả một phần (phiếu${code}); hàng còn lại vẫn ở phía khách.`;
    case 'CANCELLED':
      return `Kho đã huỷ phiếu nhập trả${code}; hàng vẫn ở phía khách, công nợ giữ nguyên.`;
    default:
      return null;
  }
}

interface DeliveryBody {
  plannedDate: string;
  warehouseCode: string | null;
  address: string | null;
  note: string | null;
  lines: { orderLineId: string; quantity: number }[];
}

/** Lập hoặc sửa một đợt giao: ngày, kho xuất, địa chỉ, số lượng từng dòng (tổng các đợt không vượt số lượng đơn). */
function DeliveryDialog({
  order,
  delivery,
  stock,
  onClose,
  onSave,
}: {
  order: SalesOrderDetail;
  delivery?: DeliveryPlan;
  /** Tồn khả dụng theo kho của các mặt hàng (để hiện cạnh kho giữ hàng của dòng). */
  stock: readonly CrmMaterialStock[];
  onClose: () => void;
  onSave: (body: DeliveryBody) => Promise<void>;
}) {
  const remaining = useMemo(() => remainingToPlan(order, delivery), [order, delivery]);
  const [initial] = useState(() => ({
    plannedDate: delivery?.plannedDate ?? order.expectedDeliveryDate ?? '',
    // Không điền sẵn kho mặc định của đơn: bỏ trống là xuất từ kho đang giữ hàng của từng dòng (A3).
    warehouseCode: delivery?.warehouseCode ?? '',
    address: delivery?.address ?? order.deliveryAddress ?? '',
    note: delivery?.note ?? '',
    quantities: Object.fromEntries(
      order.lines.map((line) => {
        const own = delivery?.lines.find((entry) => entry.orderLineId === line.id)?.plannedQuantity;
        return [line.id, own !== undefined ? String(own) : delivery ? '' : String(remaining.get(line.id) ?? 0)];
      }),
    ) as Record<string, string>,
  }));
  const [plannedDate, setPlannedDate] = useState(initial.plannedDate);
  const [warehouseCode, setWarehouseCode] = useState(initial.warehouseCode);
  const [address, setAddress] = useState(initial.address);
  const [note, setNote] = useState(initial.note);
  const [quantities, setQuantities] = useState<Record<string, string>>(initial.quantities);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const [dateError, setDateError] = useState<string>();
  const [warehouses, setWarehouses] = useState<readonly CrmWarehouseOption[]>([]);
  const [warehouseError, setWarehouseError] = useState<string>();
  const dirty = JSON.stringify({ plannedDate, warehouseCode, address, note, quantities }) !== JSON.stringify(initial);

  useEffect(() => {
    const current = delivery?.warehouseCode;
    loadWarehouses(current ? [current] : [])
      .then(setWarehouses)
      .catch((cause) => setWarehouseError(errorMessage(cause, 'Không tải được danh sách kho.')));
  }, [delivery?.warehouseCode]);

  async function save() {
    if (!plannedDate) {
      setDateError('Vui lòng nhập ngày giao dự kiến.');
      return;
    }
    const lines = order.lines
      .map((line) => ({ orderLineId: line.id, quantity: canonicalNumber(quantities[line.id] ?? '') ?? 0 }))
      .filter((line) => line.quantity > 0);
    if (!lines.length) return setError('Đợt giao phải có ít nhất một dòng.');
    setSaving(true);
    setError(undefined);
    try {
      await onSave({ plannedDate, warehouseCode: warehouseCode.trim() || null, address: address.trim() || null, note: note.trim() || null, lines });
    } finally {
      setSaving(false);
    }
  }

  const fillRemaining = () => setQuantities(Object.fromEntries(order.lines.map((line) => [line.id, String(remaining.get(line.id) ?? 0)])));
  const clearAll = () => setQuantities(Object.fromEntries(order.lines.map((line) => [line.id, ''])));
  const columns: DataColumn<SalesOrderLine>[] = [
    { title: '#', dataIndex: 'lineNo', width: 56, ...NUMERIC_COLUMN },
    {
      title: 'Mặt hàng',
      key: 'material',
      width: 260,
      sortValue: (row) => row.materialName,
      render: (_: unknown, row) => <MaterialCell code={row.materialCode} name={row.materialName} kind={row.materialKind} />,
    },
    { title: 'Số lượng đơn', dataIndex: 'quantity', width: 120, ...NUMERIC_COLUMN, render: (_: unknown, row) => `${formatQuantity(row.quantity)} ${row.unit}` },
    {
      // Kho đang giữ hàng của dòng, số còn giữ và tồn khả dụng ở kho đó: đợt nên xuất từ đúng kho này.
      title: 'Kho giữ hàng',
      key: 'reservedWarehouse',
      width: 200,
      sortValue: (row) => (row.materialKind === 'SERVICE' ? '' : (lineWarehouseCode(row, order.warehouseCode) ?? '')),
      render: (_: unknown, row) => {
        if (row.materialKind === 'SERVICE') return <span className={local.sub}>Không xuất kho</span>;
        const code = lineWarehouseCode(row, order.warehouseCode);
        const available = code ? stock.find((item) => item.materialId === row.materialId)?.byWarehouse.find((entry) => entry.warehouseCode === code)?.available : undefined;
        return (
          <span className={local.stack}>
            <span className={styles.mono}>{code ?? 'Chưa chọn'}</span>
            <span className={local.sub}>
              {row.reservationStatus === 'HELD' ? `Giữ ${formatQuantity(row.reservedQuantity)}` : row.reservationStatus ? RESERVATION_STATUS_LABELS[row.reservationStatus] : 'Chưa giữ'}
              {available !== undefined ? ` · khả dụng ${formatQuantity(available)}` : ''}
            </span>
          </span>
        );
      },
    },
    {
      title: 'Còn lập được',
      key: 'remaining',
      width: 120,
      ...NUMERIC_COLUMN,
      sortValue: (row) => remaining.get(row.id) ?? 0,
      render: (_: unknown, row) => formatQuantity(remaining.get(row.id) ?? 0),
    },
    {
      title: 'Giao đợt này',
      key: 'quantity',
      width: 150,
      // Bảng đã phân trang thì không sắp theo ô đang gõ: dòng đổi vị trí sẽ rơi sang trang khác giữa chừng.
      sortValue: linePageSize(order.lines.length) ? undefined : (row) => canonicalNumber(quantities[row.id] ?? ''),
      render: (_: unknown, row) => (
        <VnNumberInput
          className={`${local.cellInput} ${local.cellInputRight}`}
          style={{ textAlign: 'right' }}
          maxDecimals={3}
          aria-label={`Số lượng giao dòng ${row.lineNo}`}
          placeholder="0"
          value={quantities[row.id] ?? ''}
          onChange={(value) => setQuantities((current) => ({ ...current, [row.id]: value }))}
        />
      ),
    },
  ];

  return (
    <CrmDialog
      open
      drawer
      wide
      title={delivery ? `Sửa đợt ${delivery.code}` : 'Thêm đợt giao'}
      subtitle={`Đơn ${order.code} · ${order.customerName}`}
      submitting={saving}
      dirty={dirty}
      error={error}
      footerStart="Tổng các đợt không vượt số lượng đơn"
      onClose={onClose}
      onSubmit={() => void save()}
    >
      <FormSection title="Ngày và nơi giao">
        <Field label="Ngày giao dự kiến" required error={dateError}>
          <DatePickerInput
            value={plannedDate || undefined}
            onChange={(value) => {
              setPlannedDate(value);
              setDateError(undefined);
            }}
            height={38}
            aria-label="Ngày giao dự kiến"
          />
        </Field>
        <Field
          label="Kho xuất"
          error={warehouseError}
          help="Bỏ trống: xuất từ kho giữ hàng của từng dòng; hàng ở nhiều kho thì tách mỗi kho một đợt."
        >
          <SearchableSelect
            options={warehouseOptions(warehouses, warehouseCode || null)}
            value={warehouseCode}
            placeholder="Theo kho giữ hàng của dòng"
            searchPlaceholder="Tìm theo mã hoặc tên kho"
            emptyText="Không có kho phù hợp"
            clearable
            onChange={(value) => setWarehouseCode(value)}
          />
        </Field>
        <Field label="Địa chỉ giao" wide>
          <input className={styles.input} maxLength={500} value={address} onChange={(event) => setAddress(event.target.value)} />
        </Field>
      </FormSection>
      <FormSection
        title="Số lượng giao"
        columns={1}
        extra={
          <span className={local.inline}>
            <button type="button" className={styles.linkButton} onClick={fillRemaining}>
              Điền hết số còn lại
            </button>
            <button type="button" className={styles.linkButton} onClick={clearAll}>
              Xoá hết
            </button>
          </span>
        }
      >
        <div className={local.formTable}>
          <DataTable<SalesOrderLine> tableId="crm.order.delivery-form" aria-label="Số lượng giao từng dòng" rowKey="id" columns={columns} rows={order.lines} clientSort clientPageSize={linePageSize(order.lines.length)} noun="dòng" />
        </div>
      </FormSection>
      <FormSection title="Ghi chú" columns={1}>
        <Field label="Ghi chú cho thủ kho, người giao" wide>
          <textarea className={styles.textarea} rows={2} maxLength={2000} value={note} onChange={(event) => setNote(event.target.value)} />
        </Field>
      </FormSection>
    </CrmDialog>
  );
}

/** Tóm tắt theo kho những gì sẽ gửi Kho, dùng chung cho hộp xác nhận đơn và hộp yêu cầu xuất toàn bộ. */
function IssueAllSummaryList({ order }: { order: SalesOrderDetail }) {
  const summary = issueAllSummary(order);
  if (!summary.length) return <p className={local.sub}>Không còn số lượng nào cần yêu cầu xuất kho.</p>;
  return (
    <ul className={local.issueSummary} aria-label="Gửi Kho theo kho">
      {summary.map((entry) => (
        <li key={entry.warehouseCode ?? 'service'}>
          {entry.warehouseCode ? (
            <>
              Kho <span className={styles.mono}>{entry.warehouseCode}</span>: {entry.lines} dòng, {formatQuantity(entry.quantity)} đơn vị
            </>
          ) : (
            <>Dịch vụ (không qua Kho): {entry.lines} dòng, ghi nhận đã giao ngay</>
          )}
        </li>
      ))}
    </ul>
  );
}

/**
 * "Yêu cầu xuất kho toàn bộ": xem trước theo kho rồi gửi. Lỗi kiểm phần giữ hàng (sai kho, không đủ, hết hạn) hiện
 * ngay trong hộp, chưa có gì được gửi.
 */
function IssueAllDialog({
  order,
  onClose,
  onDone,
}: {
  order: SalesOrderDetail;
  onClose: () => void;
  onDone: (result: RequestIssueAllResult) => void;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  async function submit() {
    setSaving(true);
    setError(undefined);
    try {
      onDone(await requestIssueAll(order.id, { revision: order.revision }));
    } catch (cause) {
      setError(errorMessage(cause, 'Không yêu cầu xuất kho được.'));
    } finally {
      setSaving(false);
    }
  }
  return (
    <CrmDialog
      open
      title="Yêu cầu xuất kho toàn bộ?"
      subtitle={`Đơn ${order.code} · ${order.customerName}`}
      submitLabel="Gửi Kho"
      submitting={saving}
      error={error}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      <IssueAllSummaryList order={order} />
    </CrmDialog>
  );
}

/**
 * Xác nhận đơn (giữ hàng ở Kho), kèm tuỳ chọn yêu cầu xuất kho toàn bộ ngay sau đó. Đơn vượt hạn mức sang Chờ duyệt
 * hạn mức thì không yêu cầu xuất (sau khi được duyệt, bấm "Yêu cầu xuất kho toàn bộ").
 */
function ConfirmOrderDialog({
  order,
  onClose,
  onConfirmed,
  onIssued,
}: {
  order: SalesOrderDetail;
  onClose: () => void;
  onConfirmed: (order: SalesOrderDetail) => void;
  onIssued: (result: RequestIssueAllResult) => void;
}) {
  const [withIssue, setWithIssue] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  async function submit() {
    setSaving(true);
    setError(undefined);
    let confirmed: SalesOrderDetail;
    try {
      confirmed = await orderAction(order.id, 'confirm', { revision: order.revision });
    } catch (cause) {
      setError(errorMessage(cause, 'Không xác nhận được đơn.'));
      setSaving(false);
      return;
    }
    onConfirmed(confirmed);
    if (confirmed.status === 'CREDIT_PENDING') {
      toast.success(
        withIssue ? 'Đơn vượt hạn mức, đang chờ duyệt; yêu cầu xuất kho sau khi được duyệt.' : 'Đơn vượt hạn mức công nợ, đã gửi đi duyệt.',
      );
    } else if (!withIssue || confirmed.status !== 'CONFIRMED') {
      toast.success(ACTION_DONE.confirm);
    } else {
      try {
        const result = await requestIssueAll(confirmed.id, { revision: confirmed.revision });
        onIssued(result);
        reportIssueAll(result);
      } catch (cause) {
        toast.error(`Đã xác nhận đơn nhưng chưa yêu cầu xuất kho được: ${errorMessage(cause, 'vui lòng thử lại.')}`);
      }
    }
    setSaving(false);
  }
  return (
    <CrmDialog
      open
      title="Xác nhận đơn?"
      subtitle={`Đơn ${order.code} · ${order.customerName}`}
      submitLabel={withIssue ? 'Xác nhận và yêu cầu xuất kho' : 'Xác nhận'}
      submitting={saving}
      error={error}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      <p className={styles.muted}>Thiếu tồn thì không giữ dòng nào.</p>
      <label className={local.checkRow}>
        <input type="checkbox" checked={withIssue} disabled={saving} onChange={(event) => setWithIssue(event.target.checked)} />
        Yêu cầu xuất kho toàn bộ ngay sau khi xác nhận (mỗi kho một đợt)
      </label>
      {withIssue ? <IssueAllSummaryList order={order} /> : null}
    </CrmDialog>
  );
}

function OrderHeaderDialog({
  order,
  warehouses,
  onClose,
  onSave,
}: {
  order: SalesOrderDetail;
  warehouses: readonly string[];
  onClose: () => void;
  onSave: (patch: { expectedDeliveryDate: string | null; warehouseCode: string | null; deliveryAddress: string | null; note: string | null }) => Promise<void>;
}) {
  const [initial] = useState(() => ({
    expectedDeliveryDate: order.expectedDeliveryDate ?? '',
    warehouseCode: order.warehouseCode ?? '',
    deliveryAddress: order.deliveryAddress ?? '',
    note: order.note ?? '',
  }));
  const [expectedDeliveryDate, setExpectedDeliveryDate] = useState(initial.expectedDeliveryDate);
  const [warehouseCode, setWarehouseCode] = useState(initial.warehouseCode);
  const [deliveryAddress, setDeliveryAddress] = useState(initial.deliveryAddress);
  const [note, setNote] = useState(initial.note);
  const [saving, setSaving] = useState(false);
  const dirty = JSON.stringify({ expectedDeliveryDate, warehouseCode, deliveryAddress, note }) !== JSON.stringify(initial);
  async function save() {
    setSaving(true);
    try {
      await onSave({
        expectedDeliveryDate: expectedDeliveryDate || null,
        warehouseCode: warehouseCode.trim() || null,
        deliveryAddress: deliveryAddress.trim() || null,
        note: note.trim() || null,
      });
    } finally {
      setSaving(false);
    }
  }
  return (
    <CrmDialog open wide title="Thông tin giao hàng" subtitle={`Đơn ${order.code}`} submitting={saving} dirty={dirty} onClose={onClose} onSubmit={() => void save()}>
      <FormSection>
        <Field label="Ngày giao dự kiến" help="Hạn giữ hàng = ngày giao dự kiến + 2 ngày">
          <DatePickerInput value={expectedDeliveryDate || undefined} onChange={setExpectedDeliveryDate} height={38} aria-label="Ngày giao dự kiến" />
        </Field>
        <Field label="Kho giữ hàng mặc định" hint={warehouses.length ? `Kho đang có hàng: ${warehouses.join(', ')}` : undefined}>
          <WarehouseSelect value={warehouseCode} onChange={(code) => setWarehouseCode(code ?? '')} placeholder="Chọn kho mặc định" />
        </Field>
        <Field label="Địa chỉ giao" wide>
          <input className={styles.input} maxLength={500} value={deliveryAddress} onChange={(event) => setDeliveryAddress(event.target.value)} />
        </Field>
        <Field label="Ghi chú" wide>
          <textarea className={styles.textarea} rows={3} maxLength={4000} value={note} onChange={(event) => setNote(event.target.value)} />
        </Field>
      </FormSection>
    </CrmDialog>
  );
}
