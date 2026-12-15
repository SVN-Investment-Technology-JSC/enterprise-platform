'use client';

import {
  CRM_LIST_PAGE_SIZE,
  SALES_ORDER_SOURCE_LABELS,
  SALES_ORDER_STATUS_LABELS,
  salesOrderStatusLabel,
  type ContractSummary,
  type SalesOrderStatus,
  type SalesOrderSummary,
} from '@enterprise-platform/contracts-crm';
import { SearchableSelect, toast } from '@enterprise-platform/shared-ui';
import { DatePickerInput } from '@enterprise-platform/shared-ui/date-picker';
import { Plus, ShoppingCart } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { CrmDialog, Field, StatusPill } from '../components/crm-ui';
import { QuickAddCustomer, withCustomer, type CustomerRef } from '../components/quick-add-customer';
import { useDebounced } from '../components/use-debounced';
import { usePagedList } from '../components/use-paged-list';
import { WarehouseSelect } from '../components/warehouse-select';
import { createOrder, errorMessage, listContracts, listCustomers, listOrders } from '../crm-api';
import { labelOptions, useCrm } from '../crm-context';
import { ORDER_STATUS_TONE } from '../fulfillment.model';
import { NO_PRICE_LISTS_TEXT, PriceListSelect, priceListOptions, todayInVietnam, usePriceLists } from '../pricing/price-list-select';
import { personName } from '../sales.model';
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
  toSortParam,
  type DataColumn,
  type SortState,
} from '../ui';
import local from './fulfillment.module.scss';

/** Được lập, xác nhận đơn bán (`crm.order.write`). */
export function useCanWriteOrder(): boolean {
  const { capabilities } = useCrm();
  return capabilities.isTenantAdmin || capabilities.canWriteOrder;
}

type LateFilter = 'all' | 'late';

const LATE_OPTIONS = [
  { value: 'all' as const, label: 'Mọi đơn' },
  { value: 'late' as const, label: 'Chỉ đơn giao trễ' },
];

/**
 * Danh sách đơn bán trong phạm vi dữ liệu (T4-16): cờ giao trễ (đợt quá ngày dự kiến chưa xuất kho), lọc "chỉ đơn
 * giao trễ" (ORD-06), trạng thái, người phụ trách; sắp xếp mọi cột ở server.
 */
export function OrdersPage({ onOpen }: { onOpen: (id: string) => void }) {
  const { people, currentUserId } = useCrm();
  const canWrite = useCanWriteOrder();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [ownerUserId, setOwnerUserId] = useState('');
  const [late, setLate] = useState<LateFilter>('all');
  const [sort, setSort] = useState<SortState>();
  const [pageSize, setPageSize] = useState(CRM_LIST_PAGE_SIZE);
  const [creating, setCreating] = useState(false);
  const q = useDebounced(search.trim(), 350);
  const query = {
    q,
    status: (status || undefined) as SalesOrderStatus | undefined,
    ownerUserId,
    late: late === 'late' || undefined,
    sort: toSortParam(sort),
  };
  const list = usePagedList(JSON.stringify({ ...query, pageSize }), pageSize, (page) => listOrders({ ...query, includeBranch: true, page, limit: pageSize }));

  const columns = useMemo<DataColumn<SalesOrderSummary>[]>(
    () => [
      // Không có cột mã đơn: ô chính là khách hàng, dòng phụ là nguồn đơn (ô tìm kiếm vẫn tìm theo mã).
      {
        title: 'Khách hàng',
        dataIndex: 'customerName',
        width: 300,
        render: (value: string, row) => (
          <PrimaryCell
            title={
              <span className={local.inline}>
                {value}
                {row.late ? <StatusPill tone="danger">Giao trễ</StatusPill> : null}
              </span>
            }
            sub={SALES_ORDER_SOURCE_LABELS[row.source]}
          />
        ),
      },
      {
        title: 'Trạng thái',
        dataIndex: 'status',
        width: 170,
        render: (value: SalesOrderStatus, row) => (
          <StatusPill tone={ORDER_STATUS_TONE[value]}>{salesOrderStatusLabel(value, row.anyDelivered)}</StatusPill>
        ),
      },
      { title: 'Ngày đơn', dataIndex: 'orderDate', width: 120, render: (value: string) => <DateCell value={value} /> },
      {
        title: 'Giao dự kiến',
        dataIndex: 'expectedDeliveryDate',
        width: 130,
        render: (value: string | null, row) => <DateCell value={value} overdue={row.late} />,
      },
      { title: 'Tổng cộng', dataIndex: 'totalAmount', width: 150, ...NUMERIC_COLUMN, render: (value: number) => <MoneyCell value={value} /> },
      {
        title: 'Còn phải thu',
        dataIndex: 'outstanding',
        width: 150,
        ...NUMERIC_COLUMN,
        render: (value: number | null | undefined) => <MoneyCell value={value || null} danger={Boolean(value && value > 0)} />,
      },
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

  const filtered = Boolean(search || status || ownerUserId || late !== 'all');
  const resetFilters = () => {
    setSearch('');
    setStatus('');
    setOwnerUserId('');
    setLate('all');
  };
  const createButton = canWrite ? (
    <button type="button" className={styles.buttonPrimary} onClick={() => setCreating(true)}>
      <Plus size={15} /> Lập đơn bán
    </button>
  ) : null;

  return (
    <div className={styles.page}>
      <PageHeader
        title="Đơn bán"
        count={list.loading && !list.items.length ? undefined : list.total}
        description="Đơn bán trong phạm vi bạn được xem, kèm tiến độ giao và số còn phải thu. Bấm một dòng để mở đơn."
        actions={createButton}
      />
      <Card flush aria-label="Danh sách đơn bán">
        <FilterBar active={filtered} onReset={resetFilters}>
          <SearchInput value={search} onChange={setSearch} placeholder="Tìm theo mã đơn, tên khách…" aria-label="Tìm đơn bán" />
          <FilterItem>
            <SearchableSelect options={labelOptions(SALES_ORDER_STATUS_LABELS)} value={status} placeholder="Mọi trạng thái" clearable onChange={setStatus} />
          </FilterItem>
          <FilterItem wide>
            <PersonSelect people={people} currentUserId={currentUserId} value={ownerUserId} placeholder="Mọi người phụ trách" onChange={setOwnerUserId} />
          </FilterItem>
          <ChipGroup aria-label="Tiến độ giao" options={LATE_OPTIONS} value={late} onChange={setLate} />
        </FilterBar>
        <DataTable<SalesOrderSummary>
          tableId="crm.orders"
          aria-label="Bảng đơn bán"
          rowKey="id"
          columns={columns}
          rows={list.items}
          loading={list.loading}
          error={list.error}
          onRetry={list.reload}
          sort={sort}
          onSortChange={setSort}
          onRowClick={(row) => onOpen(row.id)}
          noun="đơn"
          empty={
            filtered
              ? {
                  title: 'Không có đơn phù hợp bộ lọc',
                  description: 'Thử bỏ bớt điều kiện lọc hoặc tìm bằng từ khác.',
                  action: (
                    <button type="button" className={styles.buttonGhost} onClick={resetFilters}>
                      Xoá bộ lọc
                    </button>
                  ),
                }
              : {
                  title: 'Chưa có đơn bán nào',
                  description: canWrite ? 'Lập đơn trực tiếp, từ hợp đồng, hoặc chuyển từ báo giá khách đã chấp nhận.' : undefined,
                  icon: <ShoppingCart size={22} />,
                  action: createButton ?? undefined,
                }
          }
          pagination={{ page: list.page, total: list.total, pageSize, onChange: list.goTo, onPageSizeChange: setPageSize }}
        />
      </Card>
      {creating ? (
        <CreateOrderDialog
          onClose={() => setCreating(false)}
          onCreated={(id) => {
            setCreating(false);
            onOpen(id);
          }}
        />
      ) : null}
    </div>
  );
}

/**
 * Lập đơn trực tiếp cho khách, hoặc từ hợp đồng đang hiệu lực (giá khung của hợp đồng ưu tiên), trong ngăn kéo bên
 * phải. Bảng giá chọn tay, bắt buộc (mặt hàng ngoài hợp đồng lấy giá theo bảng này). Dòng thêm ở màn chi tiết.
 */
export function CreateOrderDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const [customers, setCustomers] = useState<readonly CustomerRef[]>([]);
  const [contracts, setContracts] = useState<readonly ContractSummary[]>([]);
  const [contractId, setContractId] = useState('');
  const [customerId, setCustomerId] = useState('');
  const [warehouseCode, setWarehouseCode] = useState('');
  const [expectedDeliveryDate, setExpectedDeliveryDate] = useState('');
  const [deliveryAddress, setDeliveryAddress] = useState('');
  const [note, setNote] = useState('');
  const [priceListId, setPriceListId] = useState('');
  const [priceListError, setPriceListError] = useState<string>();
  const [customerError, setCustomerError] = useState<string>();
  const { lists: priceLists, loaded: priceListsLoaded } = usePriceLists();
  const priceDate = todayInVietnam();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const dirty = Boolean(contractId || customerId || warehouseCode || expectedDeliveryDate || deliveryAddress.trim() || note.trim() || priceListId);
  const contract = contracts.find((item) => item.id === contractId);

  useEffect(() => {
    listCustomers({ limit: 100 })
      .then((page) => setCustomers(page.items))
      .catch(() => undefined);
    listContracts({ status: 'ACTIVE', limit: 100 })
      .then((page) => setContracts(page.items))
      .catch(() => undefined);
  }, []);

  async function save() {
    const missingCustomer = !contractId && !customerId;
    setCustomerError(missingCustomer ? 'Vui lòng chọn khách hàng hoặc hợp đồng.' : undefined);
    setPriceListError(priceListId ? undefined : 'Vui lòng chọn bảng giá.');
    if (missingCustomer || !priceListId) return;
    setSaving(true);
    setError(undefined);
    try {
      const created = await createOrder({
        contractId: contractId || null,
        customerId: contractId ? null : customerId,
        priceListId,
        warehouseCode: warehouseCode.trim() || null,
        expectedDeliveryDate: expectedDeliveryDate || null,
        deliveryAddress: deliveryAddress.trim() || null,
        note: note.trim() || null,
      });
      toast.success(`Đã lập đơn ${created.code}.`);
      onCreated(created.id);
    } catch (cause) {
      setError(errorMessage(cause, 'Không lập được đơn bán.'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <CrmDialog
      open
      drawer
      title="Lập đơn bán"
      subtitle="Dòng hàng thêm ở màn chi tiết sau khi lập đơn."
      submitLabel="Lập đơn"
      submitting={saving}
      dirty={dirty}
      error={error}
      footerStart="Các trường có * là bắt buộc"
      onClose={onClose}
      onSubmit={() => void save()}
    >
      <FormSection title="Khách hàng" hint="Lập từ hợp đồng đang hiệu lực để dùng giá khung, hoặc chọn thẳng khách hàng." columns={1}>
        <Field label="Từ hợp đồng">
          <SearchableSelect
            options={contracts.map((item) => ({ value: item.id, label: item.title, badge: item.code, description: item.customerName }))}
            value={contractId}
            placeholder="Không gắn hợp đồng"
            clearable
            onChange={(value) => {
              setContractId(value);
              if (value) setCustomerError(undefined);
            }}
          />
        </Field>
        <Field
          label="Hoặc khách hàng"
          error={customerError}
          hint={contract ? `Theo hợp đồng: ${contract.customerCode} - ${contract.customerName}` : undefined}
        >
          <QuickAddCustomer
            disabled={Boolean(contractId)}
            onChosen={(created) => {
              setCustomers((current) => withCustomer(current, created));
              setCustomerId(created.id);
              setCustomerError(undefined);
            }}
          >
            <SearchableSelect
              options={customers.map((item) => ({ value: item.id, label: item.name, badge: item.code }))}
              value={contractId ? '' : customerId}
              placeholder={contract ? 'Khách của hợp đồng' : 'Chọn khách hàng'}
              disabled={Boolean(contractId)}
              clearable
              onChange={(value) => {
                setCustomerId(value);
                if (value) setCustomerError(undefined);
              }}
            />
          </QuickAddCustomer>
        </Field>
      </FormSection>
      <FormSection title="Giá và giao hàng">
        <Field
          label="Bảng giá"
          required
          error={priceListError}
          hint={priceListsLoaded && !priceListOptions(priceLists, priceDate).length ? NO_PRICE_LISTS_TEXT : undefined}
        >
          <PriceListSelect
            lists={priceLists}
            date={priceDate}
            value={priceListId}
            onChange={(value) => {
              setPriceListId(value);
              setPriceListError(undefined);
            }}
          />
        </Field>
        <Field label="Kho giữ hàng mặc định" hint="Bỏ trống: dùng kho của hợp đồng (nếu có)">
          <WarehouseSelect value={warehouseCode} onChange={(code) => setWarehouseCode(code ?? '')} placeholder="Chọn kho mặc định" />
        </Field>
        <Field label="Ngày giao dự kiến" hint="Hạn giữ hàng = ngày giao dự kiến + 2 ngày">
          <DatePickerInput value={expectedDeliveryDate || undefined} onChange={setExpectedDeliveryDate} height={38} aria-label="Ngày giao dự kiến" />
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
