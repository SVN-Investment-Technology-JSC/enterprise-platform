'use client';

import { CRM_LIST_PAGE_SIZE, type CustomerKind, type CustomerSummary } from '@enterprise-platform/contracts-crm';
import { SearchableSelect } from '@enterprise-platform/shared-ui';
import { Plus, Users } from 'lucide-react';
import { useMemo, useState } from 'react';
import { StatusPill } from '../components/crm-ui';
import { useDebounced } from '../components/use-debounced';
import { usePagedList } from '../components/use-paged-list';
import { listCustomers } from '../crm-api';
import { groupOptions, kindOptions, useCanWrite, useCrm } from '../crm-context';
import { personName } from '../sales.model';
import styles from '../sales.module.scss';
import {
  Card,
  CodeCell,
  DataTable,
  DateCell,
  FilterBar,
  FilterItem,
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
import { CustomerFormDialog } from './customer-form';

const SYSTEM_KIND_TONE: Readonly<Record<string, 'info' | 'success' | 'neutral'>> = {
  LEAD_CUSTOMER: 'info',
  CUSTOMER: 'success',
  INACTIVE: 'neutral',
};

/** Màu nhãn phân loại: ba phân loại hệ thống giữ màu cũ, phân loại do tenant tạo dùng màu cảnh báo nhẹ. */
export function kindTone(kind: CustomerKind): 'info' | 'success' | 'neutral' | 'warning' {
  return SYSTEM_KIND_TONE[kind] ?? 'warning';
}

/**
 * Danh sách khách hàng trong phạm vi dữ liệu: tìm theo mã, tên, MST; lọc nhóm, phân loại, người phụ trách; sắp xếp
 * mọi cột ở server, kéo co giãn cột; phân trang theo số trang để chạy được với hàng chục nghìn khách.
 */
export function CustomerList({ onOpen }: { onOpen: (id: string) => void }) {
  const { people, groups, kinds, currentUserId } = useCrm();
  const canWrite = useCanWrite();
  const [search, setSearch] = useState('');
  const [groupId, setGroupId] = useState('');
  const [kind, setKind] = useState('');
  const [ownerUserId, setOwnerUserId] = useState('');
  const [sort, setSort] = useState<SortState>();
  const [pageSize, setPageSize] = useState(CRM_LIST_PAGE_SIZE);
  const [creating, setCreating] = useState(false);
  const q = useDebounced(search.trim(), 350);

  const query = { q, groupId, kind: kind || undefined, ownerUserId, sort: toSortParam(sort) };
  const list = usePagedList(JSON.stringify({ ...query, pageSize }), pageSize, (page) => listCustomers({ ...query, includeBranch: true, page, limit: pageSize }));

  const columns = useMemo<DataColumn<CustomerSummary>[]>(
    () => [
      { title: 'Tên khách hàng', dataIndex: 'name', width: 300, render: (value: string) => <PrimaryCell title={value} /> },
      { title: 'Mã số thuế', dataIndex: 'taxCode', width: 140, render: (value: string | null) => <CodeCell value={value} /> },
      { title: 'Nhóm', dataIndex: 'groupName', width: 160, render: (value: string | null) => <TextCell value={value} /> },
      {
        title: 'Phân loại',
        dataIndex: 'kindName',
        width: 170,
        render: (value: string, row) => <StatusPill tone={kindTone(row.kind)}>{value}</StatusPill>,
      },
      { title: 'Tỉnh/thành', dataIndex: 'province', width: 140, render: (value: string | null) => <TextCell value={value} /> },
      { title: 'Khu vực', dataIndex: 'region', width: 130, render: (value: string | null) => <TextCell value={value} /> },
      { title: 'Liên hệ chính', dataIndex: 'primaryContactName', width: 180, render: (value: string | null) => <TextCell value={value} /> },
      {
        title: 'Người phụ trách',
        dataIndex: 'ownerUserId',
        width: 190,
        render: (value: string) => <PersonChip name={value ? personName(people, value) : undefined} userId={value} />,
      },
      { title: 'Cập nhật', dataIndex: 'updatedAt', width: 130, render: (value: string) => <DateCell value={value} /> },
    ],
    [people],
  );

  const filtered = Boolean(search || groupId || kind || ownerUserId);
  const resetFilters = () => {
    setSearch('');
    setGroupId('');
    setKind('');
    setOwnerUserId('');
  };

  return (
    <div className={styles.page}>
      <PageHeader
        title="Khách hàng"
        count={list.loading && !list.items.length ? undefined : list.total}
        description="Hồ sơ khách hàng trong phạm vi bạn được xem. Bấm một dòng để mở hồ sơ."
        actions={
          canWrite ? (
            <button type="button" className={styles.buttonPrimary} onClick={() => setCreating(true)}>
              <Plus size={15} /> Thêm khách hàng
            </button>
          ) : null
        }
      />
      <Card flush aria-label="Danh sách khách hàng">
        <FilterBar active={filtered} onReset={resetFilters}>
          <SearchInput value={search} onChange={setSearch} placeholder="Tìm theo mã, tên, mã số thuế…" aria-label="Tìm khách hàng" />
          <FilterItem>
            <SearchableSelect options={groupOptions(groups)} value={groupId} placeholder="Tất cả nhóm" clearable onChange={setGroupId} />
          </FilterItem>
          <FilterItem>
            <SearchableSelect options={kindOptions(kinds)} value={kind} placeholder="Mọi phân loại" clearable onChange={setKind} />
          </FilterItem>
          <FilterItem wide>
            <PersonSelect people={people} currentUserId={currentUserId} value={ownerUserId} placeholder="Mọi người phụ trách" onChange={setOwnerUserId} />
          </FilterItem>
        </FilterBar>
        <DataTable<CustomerSummary>
          tableId="crm.customers"
          aria-label="Bảng khách hàng"
          rowKey="id"
          columns={columns}
          rows={list.items}
          loading={list.loading}
          error={list.error}
          onRetry={list.reload}
          sort={sort}
          onSortChange={setSort}
          onRowClick={(row) => onOpen(row.id)}
          noun="khách hàng"
          empty={
            filtered
              ? {
                  title: 'Không có khách hàng phù hợp bộ lọc',
                  description: 'Thử bỏ bớt điều kiện lọc hoặc tìm bằng từ khác.',
                  action: (
                    <button type="button" className={styles.buttonGhost} onClick={resetFilters}>
                      Xoá bộ lọc
                    </button>
                  ),
                }
              : {
                  title: 'Chưa có khách hàng nào',
                  description: canWrite ? 'Thêm khách hàng đầu tiên, hoặc chuyển đổi từ lead.' : undefined,
                  icon: <Users size={22} />,
                  action: canWrite ? (
                    <button type="button" className={styles.buttonPrimary} onClick={() => setCreating(true)}>
                      <Plus size={15} /> Thêm khách hàng
                    </button>
                  ) : undefined,
                }
          }
          pagination={{ page: list.page, total: list.total, pageSize, onChange: list.goTo, onPageSizeChange: setPageSize }}
        />
      </Card>
      {creating ? (
        <CustomerFormDialog
          onClose={() => setCreating(false)}
          onSaved={(customer) => {
            setCreating(false);
            onOpen(customer.id);
          }}
        />
      ) : null}
    </div>
  );
}
