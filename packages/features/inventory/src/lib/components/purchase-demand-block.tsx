'use client';

import type { PurchaseDemandLine, Supplier } from '@enterprise-platform/contracts-inventory';
import { formatDate } from '@enterprise-platform/shared-ui';
import { ChevronDown, ChevronUp, TriangleAlert } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { loadPurchaseDemand, loadSuppliers, type InventoryWorkspace } from '../inventory-api';
import { formatNumber } from '../inventory-labels';
import { useInventoryPermissions } from '../inventory-permissions';
import { draftLinesFromDemand, proposalSourceLabel, suggestedSupplierId } from '../purchasing.model';
import { fold } from '../trade-items.model';
import { Button } from '../ui/button';
import { DataTable, type DataColumn } from '../ui/data-table';
import { Input } from '../ui/input';
import { PurchaseOrderDialog } from './purchase-order-dialog';

/**
 * Khối bảng "Nhu cầu cần mua" ở đầu trang Mua hàng: mỗi dòng là một dòng đề xuất vật tư đã duyệt mà chưa nằm đủ trong
 * đơn mua. Thủ kho tích chọn các dòng rồi bấm "Tạo đơn mua" (cùng vật tư tự gộp một dòng); Kho không tự sinh đơn nháp
 * vì đơn cần nhà cung cấp, đơn giá và số lượng do thủ kho quyết. Bảng gợi ý số đang về, nhà cung cấp và giá gần nhất.
 */
export function PurchaseDemandBlock({
  workspace,
  refreshKey = 0,
  onOrdersChanged,
}: {
  readonly workspace: InventoryWorkspace;
  /** Đổi giá trị để tải lại (ví dụ sau khi đơn mua đổi ở nơi khác). */
  readonly refreshKey?: number;
  /** Gọi khi vừa tạo đơn để tải lại danh sách đơn mua bên dưới. */
  readonly onOrdersChanged?: () => void;
}) {
  const { canManage, canWriteTransactions } = useInventoryPermissions();
  const canBuy = canWriteTransactions || canManage;
  const [allRows, setRows] = useState<PurchaseDemandLine[]>();
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [error, setError] = useState<string>();
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [creating, setCreating] = useState(false);
  const [expanded, setExpanded] = useState(false);

  const reload = useCallback(async () => {
    try {
      const [demand, list] = await Promise.all([loadPurchaseDemand(), loadSuppliers({ status: 'all' })]);
      setRows(demand);
      setSuppliers(list);
      setError(undefined);
      setSelected((current) => new Set([...current].filter((id) => demand.some((line) => line.proposalLineId === id))));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không đọc được nhu cầu cần mua.');
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload, refreshKey]);

  // Dịch vụ không quản lý tồn nên không mua nhập kho được (server cũng chặn); bỏ khỏi nhu cầu để khỏi chọn nhầm.
  const rows = useMemo(() => {
    if (!allRows) return allRows;
    const services = new Set(workspace.materials.filter((item) => item.kind === 'SERVICE').map((item) => item.code));
    return allRows.filter((row) => !services.has(row.materialCode));
  }, [allRows, workspace.materials]);

  const filtered = useMemo(() => {
    const needle = fold(query.trim());
    const matched = (rows ?? []).filter((row) => !needle || [row.proposalCode, row.sourceCode ?? '', proposalSourceLabel(row.sourceType), row.materialCode, row.materialName].some((value) => fold(value).includes(needle)));
    // Cùng vật tư nằm cạnh nhau để thấy các đề xuất đang cùng cần vật tư đó.
    return [...matched].sort((a, b) => a.materialCode.localeCompare(b.materialCode) || a.proposalCode.localeCompare(b.proposalCode));
  }, [rows, query]);
  const proposalsPerMaterial = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const row of rows ?? []) map.set(row.materialCode, (map.get(row.materialCode) ?? new Set()).add(row.proposalId));
    return map;
  }, [rows]);

  const toggle = useCallback((id: string) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const chosen = useMemo(() => (rows ?? []).filter((row) => selected.has(row.proposalLineId)), [rows, selected]);
  const initialLines = useMemo(() => draftLinesFromDemand(chosen), [chosen]);
  const initialSupplierId = useMemo(() => suggestedSupplierId(chosen), [chosen]);
  const allVisibleSelected = filtered.length > 0 && filtered.every((row) => selected.has(row.proposalLineId));

  const columns = useMemo<DataColumn<PurchaseDemandLine>[]>(() => {
    const list: DataColumn<PurchaseDemandLine>[] = [];
    if (canBuy) {
      list.push({
        key: 'select',
        header: (
          <input
            type="checkbox"
            aria-label="Chọn tất cả nhu cầu cần mua"
            checked={allVisibleSelected}
            onChange={() =>
              setSelected((current) => {
                const next = new Set(current);
                for (const row of filtered) {
                  if (allVisibleSelected) next.delete(row.proposalLineId);
                  else next.add(row.proposalLineId);
                }
                return next;
              })
            }
          />
        ),
        label: 'Chọn',
        width: 48,
        minWidth: 48,
        sortValue: false,
        render: (row) => (
          <input type="checkbox" aria-label={`Chọn ${row.proposalCode} ${row.materialCode}`} checked={selected.has(row.proposalLineId)} onChange={() => toggle(row.proposalLineId)} />
        ),
      });
    }
    list.push(
      {
        key: 'material',
        header: 'Vật tư',
        width: 240,
        sortValue: (row) => row.materialCode,
        render: (row) => (
          <span className="flex min-w-0 flex-col">
            <span className="font-mono text-sm font-semibold text-slate-800">{row.materialCode}</span>
            <span className="break-words text-xs text-slate-500">{row.materialName}</span>
            {(proposalsPerMaterial.get(row.materialCode)?.size ?? 0) > 1 ? (
              <span className="text-[11px] font-semibold text-amber-700">{proposalsPerMaterial.get(row.materialCode)?.size} đề xuất cùng cần vật tư này</span>
            ) : null}
          </span>
        ),
      },
      {
        key: 'proposal',
        header: 'Đề xuất / Nguồn',
        width: 210,
        sortValue: (row) => row.proposalCode,
        render: (row) => (
          <span className="flex flex-col">
            <span className="font-mono text-xs font-semibold text-slate-700">{row.proposalCode}</span>
            <span className="text-[11px] text-slate-500">
              {proposalSourceLabel(row.sourceType)}
              {row.sourceCode ? <span className="font-mono"> · {row.sourceCode}</span> : null}
            </span>
          </span>
        ),
      },
      {
        key: 'remaining',
        header: 'Còn phải mua',
        align: 'right',
        width: 130,
        sortValue: (row) => row.remaining,
        render: (row) => (
          <span className="tabular-nums font-bold text-red-700">
            {formatNumber(row.remaining)}
            {row.unit ? <span className="ml-1 text-xs font-normal text-slate-500">{row.unit}</span> : null}
          </span>
        ),
      },
      {
        key: 'incoming',
        header: 'Đang về',
        align: 'right',
        width: 110,
        sortValue: (row) => row.incoming,
        render: (row) =>
          row.incoming > 0 ? (
            <span className="tabular-nums font-semibold text-sky-700">
              {formatNumber(row.incoming)}
              {row.unit ? <span className="ml-1 text-xs font-normal text-slate-500">{row.unit}</span> : null}
            </span>
          ) : (
            <span className="text-slate-400">—</span>
          ),
      },
      {
        key: 'neededOn',
        header: 'Cần trước',
        width: 110,
        sortValue: (row) => row.neededOn ?? '',
        render: (row) => (row.neededOn ? formatDate(row.neededOn) : '—'),
      },
      {
        key: 'lastSupplier',
        header: 'Nhà cung cấp gần nhất',
        width: 200,
        sortValue: (row) => row.lastSupplier?.name ?? '',
        render: (row) => (row.lastSupplier ? <span className="font-medium text-slate-800">{row.lastSupplier.name}</span> : <span className="text-slate-500">Chưa từng mua</span>),
      },
      {
        key: 'lastUnitPrice',
        header: 'Đơn giá gần nhất',
        align: 'right',
        width: 130,
        sortValue: (row) => row.lastUnitPrice ?? -1,
        render: (row) => (row.lastUnitPrice !== null ? <span className="tabular-nums font-semibold text-slate-800">{formatNumber(row.lastUnitPrice)}</span> : '—'),
      },
    );
    return list;
  }, [canBuy, allVisibleSelected, filtered, selected, toggle, proposalsPerMaterial]);

  return (
    <section aria-label="Nhu cầu cần mua" className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white px-4 py-2 shadow-sm">
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-1 basis-80 flex-col gap-0.5">
          <h2 className="m-0 flex items-center gap-2 text-base font-bold text-slate-900">
            Nhu cầu cần mua
            {rows ? <span className="rounded-full bg-red-50 px-2 py-0.5 text-xs font-bold text-red-700">{rows.length}</span> : null}
          </h2>
          <span className="text-sm leading-snug text-slate-500">
            {expanded
              ? 'Dòng đề xuất vật tư đã duyệt chưa đủ trong đơn mua. Còn thiếu = số đề xuất trừ số đã đặt ở đơn đang hiệu lực, chưa trừ tồn kho.'
              : rows
                ? rows.length
                  ? 'Bấm mở rộng để chọn dòng và tạo đơn mua.'
                  : 'Không còn nhu cầu nào cần mua.'
                : 'Đang tải…'}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button type="button" variant="ghost" onClick={() => void reload()}>
            Làm mới
          </Button>
          {canBuy ? (
            <Button type="button" disabled={chosen.length === 0} onClick={() => setCreating(true)}>
              {chosen.length ? `Tạo đơn mua (${chosen.length} dòng)` : 'Tạo đơn mua'}
            </Button>
          ) : null}
          <Button type="button" variant="ghost" aria-expanded={expanded} aria-label={expanded ? 'Thu gọn nhu cầu cần mua' : 'Mở nhu cầu cần mua'} onClick={() => setExpanded((value) => !value)}>
            {expanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
          </Button>
        </div>
      </header>

      {error ? (
        <p role="alert" className="m-0 flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-700">
          <TriangleAlert size={16} /> {error}
        </p>
      ) : null}

      {expanded ? (
        <>
          {rows && rows.length > 6 ? (
            <Input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Tìm đề xuất, đơn bán, vật tư…"
              aria-label="Tìm nhu cầu cần mua"
              className="w-full max-w-sm shrink-0"
            />
          ) : null}
          {!rows && !error ? <p className="m-0 text-sm text-slate-500">Đang tải nhu cầu cần mua…</p> : null}
          {rows && rows.length === 0 ? <p className="m-0 text-sm text-slate-500">Không còn nhu cầu nào cần mua: mọi đề xuất đã duyệt đều nằm trong đơn mua.</p> : null}
          {rows && rows.length > 0 && filtered.length === 0 ? <p className="m-0 text-sm text-slate-500">Không có dòng khớp tìm kiếm.</p> : null}
          {filtered.length > 0 ? (
            <DataTable<PurchaseDemandLine>
              tableId="inventory.purchase-demand"
              aria-label="Bảng nhu cầu cần mua"
              columns={columns}
              rows={filtered}
              rowKey={(row) => row.proposalLineId}
              selectedKey={null}
              pagination={{ defaultPageSize: 10 }}
              className="max-h-[320px] rounded-md border border-slate-200"
            />
          ) : null}
        </>
      ) : null}

      {creating ? (
        <PurchaseOrderDialog
          initialLines={initialLines}
          initialSupplierId={initialSupplierId}
          suppliers={suppliers}
          materials={workspace.materials}
          onClose={() => setCreating(false)}
          onSaved={async () => {
            setSelected(new Set());
            await reload();
            onOrdersChanged?.();
          }}
        />
      ) : null}
    </section>
  );
}
