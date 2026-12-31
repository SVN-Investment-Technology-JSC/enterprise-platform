'use client';

import type { Asset, InstalledMaterial, Warehouse } from '@enterprise-platform/contracts-inventory';
import { Popconfirm } from '@enterprise-platform/shared-ui';
import { ChevronsDownUp, ChevronsUpDown, Network, Plus, Table as TableIcon, Unlink } from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { buildAssetTree } from '../asset-tree.model';
import { formatNumber } from '../inventory-labels';
import { AssetListModal } from './asset-list-modal';
import type { BulkReturnItemEntry } from './bulk-return-dialog';
import { Button } from '../ui/button';
import { cn } from '../ui/cn';
import { FilterBar, FilterSearch } from '../ui/filter-bar';
import { TreeRow, TreeView } from '../ui/tree';
import { useFillViewportHeight } from '../ui/use-fill-viewport';
import { useMediaQuery } from '../ui/use-media-query';

/**
 * Khung hai cột của màn Cây tài sản: thanh trên (tiêu đề, công tắc Cây/Dạng bảng, nút Thêm) trải hai cột, dưới là cây bên
 * trái và chi tiết bên phải. Từ 960px khung chiếm đúng phần màn hình còn lại để cả trang vừa một khung hình; cây và chi
 * tiết mỗi bên tự cuộn trong khung. Hẹp hơn thì xếp một cột và trang cuộn như thường.
 */
export function AssetWorkspaceFrame({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const idle = useRef<HTMLDivElement>(null);
  const wide = useMediaQuery('(min-width: 60.01rem)');
  useEffect(() => {
    if (!wide && ref.current) {
      ref.current.style.height = '';
      ref.current.style.marginBottom = '';
    }
  }, [wide]);
  useFillViewportHeight(wide ? ref : idle, 420, wide, 16);
  return (
    <div
      ref={ref}
      className="grid grid-cols-1 items-start gap-x-4 gap-y-3 min-[60.01rem]:grid-cols-[clamp(19rem,27vw,28rem)_minmax(0,1fr)] min-[60.01rem]:grid-rows-[auto_minmax(0,1fr)] min-[60.01rem]:items-stretch min-[60.01rem]:[&>aside]:h-full min-[60.01rem]:[&>section]:min-h-0 min-[60.01rem]:[&>section]:overflow-y-auto"
    >
      {children}
    </div>
  );
}

export function AssetTree({
  assets,
  installed,
  warehouses,
  selectedId,
  busy,
  onSelect,
  onInstall,
  onUninstall,
  onReturn,
  onBulkReturn,
  onMove,
  onAddAsset,
  onDeclareAsset,
}: {
  assets: readonly Asset[];
  installed?: readonly InstalledMaterial[];
  warehouses?: readonly Warehouse[];
  selectedId?: string;
  busy?: boolean;
  onSelect: (id: string) => void;
  onInstall?: (parent: Asset) => void;
  onUninstall?: (asset: Asset, line: InstalledMaterial) => void;
  onReturn?: (asset: Asset) => void;
  onBulkReturn?: (entries: BulkReturnItemEntry[]) => Promise<void> | void;
  onRename?: (asset: Asset, name: string) => void;
  onMove?: (asset: Asset, parentCode: string | null) => void;
  onAddAsset?: (parentCode?: string) => void;
  /** Khai thiết bị mới không lấy từ kho (ví dụ thiết bị của khách). */
  onDeclareAsset?: () => void;
}) {
  const [query, setQuery] = useState('');
  /** Trạng thái mở hộp thoại Danh mục thiết bị (dạng bảng). */
  const [isTableModalOpen, setIsTableModalOpen] = useState(false);

  /** Nhánh đang THU. Mặc định rỗng nghĩa là mọi nhánh đều mở. */
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  /** Trạng thái kéo thả nút. */
  const [draggedAsset, setDraggedAsset] = useState<Asset | null>(null);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);

  /** Kiểm tra `targetId` có phải con cháu của `parentCandidateId` không, để chống lặp vòng khi kéo thả. */
  const isDescendant = useCallback(
    (targetId: string, parentCandidateId: string): boolean => {
      let current = assets.find((a) => a.id === targetId);
      while (current && current.parentId) {
        if (current.parentId === parentCandidateId) return true;
        current = assets.find((a) => a.id === current?.parentId);
      }
      return false;
    },
    [assets],
  );

  const visibleIds = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return new Set(assets.map((asset) => asset.id));
    return new Set(
      assets
        .filter((asset) => asset.code.toLowerCase().includes(needle) || asset.name.toLowerCase().includes(needle))
        .map((asset) => asset.id),
    );
  }, [assets, query]);

  // Đang tìm thì bỏ qua trạng thái thu: cây tự mở đường tới mọi kết quả.
  const nodes = useMemo(
    () => buildAssetTree(assets, visibleIds, query.trim() ? new Set() : collapsed),
    [assets, visibleIds, collapsed, query],
  );

  /** Tra theo id nút: nút này là một đơn vị đã lắp, và đang lắp bao nhiêu. */
  const installedByUnit = useMemo(() => new Map((installed ?? []).map((line) => [line.unitId, line])), [installed]);

  /** Số nút con trực tiếp của từng nút. */
  const childCountOf = useMemo(() => {
    const counts = new Map<string, number>();
    for (const asset of assets) if (asset.parentId) counts.set(asset.parentId, (counts.get(asset.parentId) ?? 0) + 1);
    return counts;
  }, [assets]);

  const toggle = useCallback((id: string) => {
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const parentNodeIds = useMemo(() => new Set(childCountOf.keys()), [childCountOf]);
  const allCollapsed = parentNodeIds.size > 0 && parentNodeIds.size === collapsed.size;
  const expandAll = () => setCollapsed(new Set());
  const collapseAll = () => setCollapsed(new Set(parentNodeIds));

  return (
    <>
      {/* Thanh trên: tiêu đề, công tắc Cây / Dạng bảng và nút chính */}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 shadow-sm min-[60.01rem]:col-span-2">
        <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
          <h2 className="m-0 text-base font-bold tracking-tight text-slate-900">Cây tài sản</h2>
          <div role="group" aria-label="Chế độ xem" className="flex gap-1">
            <button
              type="button"
              aria-pressed="true"
              className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-md border-0 bg-primary px-3 text-sm font-semibold text-primary-foreground"
            >
              <Network size={15} aria-hidden="true" />
              Cây
            </button>
            <button
              type="button"
              aria-pressed="false"
              className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-md border-0 bg-transparent px-3 text-sm font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900"
              onClick={() => setIsTableModalOpen(true)}
            >
              <TableIcon size={15} aria-hidden="true" />
              Dạng bảng
            </button>
          </div>
          <span className="text-xs text-slate-500">
            {formatNumber(nodes.length)} vị trí / thiết bị{query.trim() ? ` khớp tìm kiếm (tổng ${formatNumber(assets.length)})` : ''}
          </span>
        </div>
        {onDeclareAsset ? (
          <Button
            type="button"
            size="lg"
            variant="outline"
            className="whitespace-nowrap"
            title="Khai thiết bị mới, không xuất từ kho"
            onClick={onDeclareAsset}
          >
            Khai thiết bị
          </Button>
        ) : null}
        {onAddAsset ? (
          <Button
            type="button"
            size="lg"
            className="whitespace-nowrap"
            title="Thêm thiết bị gốc cấp cao nhất"
            aria-label="Thêm thiết bị gốc"
            onClick={() => onAddAsset(undefined)}
          >
            <Plus size={14} aria-hidden="true" />
            Thêm
          </Button>
        ) : null}
      </div>

      <aside aria-label="Cây cấu trúc thiết bị" className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        <FilterBar className="flex-none flex-nowrap">
          <FilterSearch
            className="max-w-none basis-auto"
            value={query}
            placeholder="Tìm theo mã hoặc tên thiết bị…"
            aria-label="Tìm thiết bị trong cây"
            onChange={setQuery}
          />
          {parentNodeIds.size > 0 ? (
            <Button
              type="button"
              variant="outline"
              size="icon-lg"
              className="rounded-md"
              title={allCollapsed ? 'Mở rộng toàn bộ cây' : 'Thu gọn toàn bộ cây'}
              aria-label={allCollapsed ? 'Mở rộng toàn bộ cây' : 'Thu gọn toàn bộ cây'}
              onClick={allCollapsed ? expandAll : collapseAll}
            >
              {allCollapsed ? <ChevronsUpDown size={16} aria-hidden="true" /> : <ChevronsDownUp size={16} aria-hidden="true" />}
            </Button>
          ) : null}
        </FilterBar>

        <TreeView
          aria-label="Cây cấu trúc thiết bị"
          className="max-h-[60vh] min-[60.01rem]:max-h-none"
          empty={nodes.length === 0 ? 'Không có tài sản khớp tìm kiếm.' : undefined}
        >
          {nodes.map(({ asset, depth, hasChildren, expanded }) => {
            const line = installedByUnit.get(asset.id);
            const hasActions = Boolean(onInstall) || (Boolean(line) && Boolean(onUninstall)) || (!line && Boolean(onReturn));
            return (
              <TreeRow
                key={asset.id}
                depth={depth}
                label={asset.name}
                code={asset.code}
                hasChildren={hasChildren}
                expanded={expanded}
                selected={asset.id === selectedId}
                childCount={childCountOf.get(asset.id)}
                query={query}
                dragging={draggedAsset?.id === asset.id}
                dropTarget={dropTargetId === asset.id}
                onToggle={() => toggle(asset.id)}
                onSelect={() => onSelect(asset.id)}
                actions={
                  hasActions ? (
                    <>
                      {onInstall ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          className="text-slate-500 hover:bg-emerald-50 hover:text-emerald-700"
                          disabled={busy}
                          title={`Lắp vật tư vào ${asset.name}`}
                          aria-label={`Lắp vật tư vào ${asset.name}`}
                          onClick={() => onInstall(asset)}
                        >
                          <Plus aria-hidden="true" />
                        </Button>
                      ) : null}
                      {line && onUninstall ? (
                        <Popconfirm
                          title={`Tháo ${asset.name}?`}
                          description={`Xác nhận để mở form tháo dỡ và hoàn kho cho vật tư ${line.materialCode} (${line.quantity} ${line.unit ?? ''}).`}
                          okText="Tiếp tục"
                          okType="danger"
                          placement="left"
                          disabled={busy}
                          onConfirm={() => onUninstall(asset, line)}
                        >
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            className="text-slate-500 hover:bg-red-50 hover:text-red-700"
                            disabled={busy}
                            title={`Tháo ${asset.name} (${line.materialCode})`}
                            aria-label={`Tháo ${asset.name}`}
                          >
                            <Unlink aria-hidden="true" />
                          </Button>
                        </Popconfirm>
                      ) : !line && onReturn ? (
                        <Popconfirm
                          title={hasChildren ? `Gỡ cụm ${asset.name}?` : `Gỡ ${asset.name}?`}
                          description={
                            hasChildren
                              ? 'Thiết bị này đang chứa các thiết bị/chi tiết con. Xác nhận để mở form tháo dỡ cụm.'
                              : `Xác nhận để mở form tháo dỡ và hoàn kho cho thiết bị ${asset.code}.`
                          }
                          okText="Tiếp tục"
                          okType="danger"
                          placement="left"
                          disabled={busy}
                          onConfirm={() => onReturn(asset)}
                        >
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            className="text-slate-500 hover:bg-red-50 hover:text-red-700"
                            disabled={busy}
                            title={`Gỡ ${asset.name} khỏi cây`}
                            aria-label={`Gỡ ${asset.name} khỏi cây`}
                          >
                            <Unlink aria-hidden="true" />
                          </Button>
                        </Popconfirm>
                      ) : null}
                    </>
                  ) : undefined
                }
                rowProps={{
                  draggable: !busy && Boolean(onMove),
                  onDragStart: (e: React.DragEvent) => {
                    if (busy || !onMove) return;
                    setDraggedAsset(asset);
                    e.dataTransfer.setData('text/plain', asset.code);
                    e.dataTransfer.effectAllowed = 'move';
                  },
                  onDragOver: (e: React.DragEvent) => {
                    if (!draggedAsset || draggedAsset.id === asset.id || !onMove) return;
                    if (isDescendant(asset.id, draggedAsset.id)) {
                      e.dataTransfer.dropEffect = 'none';
                      return;
                    }
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'move';
                    if (dropTargetId !== asset.id) setDropTargetId(asset.id);
                  },
                  onDragLeave: () => {
                    if (dropTargetId === asset.id) setDropTargetId(null);
                  },
                  onDrop: (e: React.DragEvent) => {
                    e.preventDefault();
                    setDropTargetId(null);
                    if (!draggedAsset || draggedAsset.id === asset.id || !onMove || isDescendant(asset.id, draggedAsset.id)) return;
                    if (draggedAsset.parentId !== asset.id) onMove(draggedAsset, asset.code);
                    setDraggedAsset(null);
                  },
                  onDragEnd: () => {
                    setDraggedAsset(null);
                    setDropTargetId(null);
                  },
                }}
              />
            );
          })}
        </TreeView>

        {/* Vùng thả để đưa thiết bị lên làm nút gốc (cấp 0) */}
        {draggedAsset && onMove && draggedAsset.parentId ? (
          <div
            className={cn('mx-3 my-2 flex flex-none cursor-copy items-center justify-center gap-1.5 rounded-lg border border-dashed border-blue-600 bg-blue-50 px-3 py-2 text-center text-sm font-semibold text-blue-700')}
            onDragOver={(e) => {
              e.preventDefault();
              e.dataTransfer.dropEffect = 'move';
            }}
            onDrop={(e) => {
              e.preventDefault();
              onMove(draggedAsset, null);
              setDraggedAsset(null);
              setDropTargetId(null);
            }}
          >
            Thả vào đây để đưa “{draggedAsset.name}” lên làm nút gốc
          </div>
        ) : null}
      </aside>

      {isTableModalOpen ? (
        <AssetListModal
          assets={assets}
          installed={installed}
          warehouses={warehouses}
          selectedId={selectedId}
          busy={busy}
          onSelect={(id) => {
            onSelect(id);
            setIsTableModalOpen(false);
          }}
          onReturn={onReturn}
          onBulkReturn={onBulkReturn}
          onClose={() => setIsTableModalOpen(false)}
        />
      ) : null}
    </>
  );
}
