'use client';

import type { CreateAssetRequest, Material } from '@enterprise-platform/contracts-inventory';
import { QrCode } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { loadAuditorCandidates, loadCustodyAssets, type AuditorCandidate } from '../inventory-api';
import { CustodyAssignDialog } from './custody-assign-dialog';
import { PrintQrDialog } from './print-qr-dialog';
import { ASSET_CATEGORY_LABEL, CustodyDeclareDialog } from './custody-declare-dialog';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { DataTable, type DataColumn } from '../ui/data-table';
import { FillCard } from '../ui/fill-card';
import { FilterBar, FilterChips, FilterReset, FilterSearch } from '../ui/filter-bar';

function formatDate(value?: string): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleDateString('vi-VN');
}

/**
 * Tạm ẩn nút thu hồi ở Kho: việc thu hồi dự kiến do HRM thực hiện, chưa chốt có giữ lại ở Kho hay không.
 * Bật lại bằng cách đổi thành `true`.
 */
const REVOKE_ENABLED = false;

type CustodyState = 'IN_USE' | 'MAINTENANCE' | 'IN_STOCK' | 'STOPPED' | 'DISPOSED';

/**
 * Tình trạng của tài sản trong sổ: có người giữ là đang sử dụng; không có người giữ thì theo trạng thái của tài sản,
 * hoạt động bình thường là tồn kho.
 */
export function custodyStateOf(asset: Pick<Material, 'assignedEmployeeId' | 'status'>): CustodyState {
  if (asset.assignedEmployeeId) return 'IN_USE';
  if (asset.status === 'MAINTENANCE') return 'MAINTENANCE';
  if (asset.status === 'STOPPED') return 'STOPPED';
  if (asset.status === 'DISPOSED') return 'DISPOSED';
  return 'IN_STOCK';
}

const STATE_LABEL: Readonly<Record<CustodyState, string>> = {
  IN_USE: 'Đang sử dụng',
  MAINTENANCE: 'Bảo trì',
  IN_STOCK: 'Tồn kho',
  STOPPED: 'Ngừng hoạt động',
  DISPOSED: 'Đã thanh lý',
};

const STATE_TONE: Readonly<Record<CustodyState, { color: string; background: string; border: string }>> = {
  IN_USE: { color: '#15803d', background: '#f0fdf4', border: '#bbf7d0' },
  MAINTENANCE: { color: '#b45309', background: '#fffbeb', border: '#fde68a' },
  IN_STOCK: { color: '#1d4ed8', background: '#eff6ff', border: '#bfdbfe' },
  STOPPED: { color: '#475569', background: '#f1f5f9', border: '#cbd5e1' },
  DISPOSED: { color: '#991b1b', background: '#fef2f2', border: '#fecaca' },
};

/** Ba tình trạng có ô lọc riêng; tình trạng còn lại chỉ thấy ở "Tất cả". */
const FILTERS: readonly { id: 'ALL' | 'IN_USE' | 'MAINTENANCE' | 'IN_STOCK'; label: string }[] = [
  { id: 'ALL', label: 'Tất cả' },
  { id: 'IN_USE', label: STATE_LABEL.IN_USE },
  { id: 'MAINTENANCE', label: STATE_LABEL.MAINTENANCE },
  { id: 'IN_STOCK', label: STATE_LABEL.IN_STOCK },
];

function StatePill({ state }: { state: CustodyState }) {
  const tone = STATE_TONE[state];
  return (
    <Badge
      data-testid={`custody-state-${state}`}
      className="h-auto gap-[0.35rem] px-[0.55rem] py-[0.15rem] font-bold tracking-[0.02em]"
      style={{ color: tone.color, background: tone.background, border: `1px solid ${tone.border}` }}
    >
      <span className="inline-block size-1.5 rounded-full" style={{ background: tone.color }} />
      {STATE_LABEL[state]}
    </Badge>
  );
}

/**
 * Sổ tài sản: mọi tài sản kèm tình trạng đang sử dụng, bảo trì hay tồn kho. Dữ liệu lấy từ chính bản ghi tài sản
 * (`assignedEmployeeId`, `status`) nên không có bảng thứ hai để lệch với màn hồ sơ nhân sự. Khai báo tài sản mới và
 * cấp phát đều mở thành form riêng.
 */
export function CustodyPanel({
  canManage,
  busy,
  onAssign,
  onDeclare,
}: {
  canManage: boolean;
  busy?: boolean;
  /** `employeeId = null` là thu hồi. */
  /** Cấp phát (có `employeeId`) từ chối (reject) khi lỗi để hộp thoại hiện lý do; thu hồi tự báo lỗi ở màn. */
  onAssign: (asset: Pick<Material, 'code' | 'name'>, employeeId: string | null) => Promise<void> | void;
  onDeclare: (input: CreateAssetRequest) => Promise<void> | void;
}) {
  const [assets, setAssets] = useState<readonly Material[]>([]);
  const [loadError, setLoadError] = useState<string>();
  const [loaded, setLoaded] = useState(false);
  const [employees, setEmployees] = useState<readonly AuditorCandidate[]>([]);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<(typeof FILTERS)[number]['id']>('ALL');
  const [dialog, setDialog] = useState<{ kind: 'assign'; code?: string } | { kind: 'declare' }>();
  /** Mã tài sản đang tích chọn để in tem QR. */
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const [printing, setPrinting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    loadAuditorCandidates()
      .then((list) => {
        if (!cancelled) setEmployees(list);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const reload = useCallback(async () => {
    try {
      setAssets(await loadCustodyAssets());
      setLoadError(undefined);
    } catch {
      setLoadError('Không tải được danh sách tài sản.');
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const employeeById = useMemo(() => new Map(employees.map((e) => [e.id, e])), [employees]);
  const inStock = useMemo(() => assets.filter((a) => custodyStateOf(a) === 'IN_STOCK'), [assets]);

  const counts = useMemo(() => {
    const result: Record<string, number> = { ALL: assets.length, IN_USE: 0, MAINTENANCE: 0, IN_STOCK: 0 };
    for (const asset of assets) {
      const state = custodyStateOf(asset);
      if (state in result) result[state] += 1;
    }
    return result;
  }, [assets]);

  const rows = useMemo(() => {
    const term = search.trim().toLowerCase();
    return assets.filter((a) => {
      if (filter !== 'ALL' && custodyStateOf(a) !== filter) return false;
      if (!term) return true;
      const owner = employeeById.get(a.assignedEmployeeId ?? '');
      return [a.code, a.name, a.serialNumber, owner?.name, owner?.code].some((v) => v?.toLowerCase().includes(term));
    });
  }, [assets, employeeById, filter, search]);

  const closeDialog = () => setDialog(undefined);

  const ownerText = useCallback(
    (asset: Material) => {
      if (!asset.assignedEmployeeId) return '';
      const owner = employeeById.get(asset.assignedEmployeeId);
      return owner ? `${owner.name}${owner.code ? ` (${owner.code})` : ''}` : asset.assignedEmployeeId;
    },
    [employeeById],
  );

  const allChecked = rows.length > 0 && rows.every((asset) => checked.has(asset.code));
  const someChecked = !allChecked && rows.some((asset) => checked.has(asset.code));
  const toggleOne = useCallback(
    (code: string) =>
      setChecked((current) => {
        const next = new Set(current);
        if (next.has(code)) next.delete(code);
        else next.add(code);
        return next;
      }),
    [],
  );
  const toggleAll = useCallback(
    () =>
      setChecked((current) => {
        const next = new Set(current);
        for (const asset of rows) {
          if (allChecked) next.delete(asset.code);
          else next.add(asset.code);
        }
        return next;
      }),
    [rows, allChecked],
  );

  const columns = useMemo<DataColumn<Material>[]>(
    () => [
      {
        key: 'select',
        header: (
          <input
            type="checkbox"
            aria-label="Chọn tất cả tài sản đang lọc"
            title="Chọn tất cả đang lọc để in mã QR"
            className="cursor-pointer"
            checked={allChecked}
            ref={(element) => {
              if (element) element.indeterminate = someChecked;
            }}
            onChange={toggleAll}
          />
        ),
        label: 'Chọn',
        width: 44,
        minWidth: 44,
        align: 'center',
        sortValue: false,
        render: (asset) => (
          <span className="inline-flex">
            <input
              type="checkbox"
              aria-label={`Chọn ${asset.code}`}
              className="cursor-pointer"
              checked={checked.has(asset.code)}
              onChange={() => toggleOne(asset.code)}
            />
          </span>
        ),
      },
      {
        key: 'code',
        header: 'Mã tài sản',
        width: 150,
        minWidth: 110,
        sortValue: (asset) => asset.code,
        render: (asset) => <span className="font-mono text-sm">{asset.code}</span>,
      },
      { key: 'name', header: 'Tên tài sản', width: 260, minWidth: 160, sortValue: (asset) => asset.name, render: (asset) => asset.name },
      {
        key: 'category',
        header: 'Nhóm',
        width: 150,
        minWidth: 100,
        sortValue: (asset) => (asset.assetCategory && ASSET_CATEGORY_LABEL[asset.assetCategory]) || '',
        render: (asset) => (asset.assetCategory && ASSET_CATEGORY_LABEL[asset.assetCategory]) || '—',
      },
      {
        key: 'state',
        header: 'Trạng thái',
        width: 140,
        minWidth: 116,
        sortValue: (asset) => STATE_LABEL[custodyStateOf(asset)],
        render: (asset) => <StatePill state={custodyStateOf(asset)} />,
      },
      {
        key: 'owner',
        header: 'Người nhận',
        width: 220,
        minWidth: 130,
        sortValue: (asset) => ownerText(asset),
        render: (asset) => ownerText(asset) || '—',
      },
      {
        key: 'assignedAt',
        header: 'Ngày cấp',
        width: 124,
        minWidth: 108,
        sortValue: (asset) => (asset.assignedAt ? new Date(asset.assignedAt).getTime() : undefined),
        render: (asset) => formatDate(asset.assignedAt),
      },
      ...(canManage
        ? [
            {
              key: 'actions',
              header: 'Thao tác',
              width: 110,
              minWidth: 96,
              align: 'right',
              sortValue: false,
              render: (asset: Material) => {
                const state = custodyStateOf(asset);
                return (
                  <>
                    {state === 'IN_STOCK' ? (
                      <Button type="button" variant="outline" size="sm" className="whitespace-nowrap" disabled={busy} onClick={() => setDialog({ kind: 'assign', code: asset.code })}>
                        Cấp phát
                      </Button>
                    ) : null}
                    {state === 'IN_USE' && REVOKE_ENABLED ? (
                      <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void Promise.resolve(onAssign(asset, null)).then(reload)}>
                        Thu hồi
                      </Button>
                    ) : null}
                  </>
                );
              },
            } satisfies DataColumn<Material>,
          ]
        : []),
    ],
    [allChecked, busy, canManage, checked, onAssign, ownerText, reload, someChecked, toggleAll, toggleOne],
  );

  return (
    <section>
      <FillCard>
        <FilterBar>
          <FilterSearch
            value={search}
            placeholder="Tìm tài sản, số sê-ri hoặc nhân viên…"
            aria-label="Tìm tài sản"
            onChange={setSearch}
          />
          <FilterChips
            aria-label="Lọc theo tình trạng"
            value={filter}
            onChange={setFilter}
            options={FILTERS.map((item) => ({ id: item.id, label: item.label, count: counts[item.id] }))}
          />
          {search !== '' || filter !== 'ALL' ? (
            <FilterReset
              onClick={() => {
                setSearch('');
                setFilter('ALL');
              }}
            />
          ) : null}
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" size="lg" className="whitespace-nowrap" disabled={checked.size === 0} onClick={() => setPrinting(true)}>
              <QrCode size={14} />
              In mã QR{checked.size > 0 ? ` (${checked.size})` : ''}
            </Button>
          {canManage ? (
            <>
              <Button type="button" variant="outline" size="lg" className="whitespace-nowrap" disabled={busy} onClick={() => setDialog({ kind: 'declare' })}>
                Khai báo tài sản
              </Button>
              <Button type="button" size="lg" className="whitespace-nowrap" disabled={busy} onClick={() => setDialog({ kind: 'assign' })}>
                Cấp phát
              </Button>
            </>
          ) : null}
          </div>
        </FilterBar>
        <DataTable<Material>
          tableId="inventory.custody.assets"
          aria-label="Sổ tài sản"
          className="min-h-0 flex-1"
          columns={columns}
          rows={rows}
          rowKey={(asset) => asset.id}
          loading={!loaded}
          pagination={{ defaultPageSize: 20 }}
          empty={
            <span role={loadError ? 'alert' : undefined}>
              {loadError ?? (assets.length === 0 ? 'Chưa có tài sản nào được khai báo.' : 'Không có dòng phù hợp.')}
            </span>
          }
        />
      </FillCard>

      {printing ? (
        <PrintQrDialog
          items={assets.filter((asset) => checked.has(asset.code)).map((asset) => ({ code: asset.code, name: asset.name, unit: asset.unit }))}
          onClose={() => setPrinting(false)}
        />
      ) : null}
      {dialog?.kind === 'assign' ? (
        <CustodyAssignDialog
          assets={inStock}
          employees={employees}
          initialCode={dialog.code}
          busy={busy}
          onCancel={closeDialog}
          onSubmit={async (asset, employeeId) => {
            try {
              await onAssign(asset, employeeId);
            } finally {
              await reload();
            }
            closeDialog();
          }}
        />
      ) : null}
      {dialog?.kind === 'declare' ? (
        <CustodyDeclareDialog
          busy={busy}
          onCancel={closeDialog}
          onSubmit={async (input) => {
            try {
              await onDeclare(input);
            } finally {
              await reload();
            }
            closeDialog();
          }}
        />
      ) : null}
    </section>
  );
}
