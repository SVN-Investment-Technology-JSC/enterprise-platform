'use client';

import type { Asset, InstalledMaterial } from '@enterprise-platform/contracts-inventory';
import { ChevronsDownUp, ChevronsUpDown } from 'lucide-react';
import { useMemo, useState } from 'react';
import { buildAssetTree } from '../asset-tree.model';
import { formatNumber } from '../inventory-labels';
import { Button } from '../ui/button';
import { cn } from '../ui/cn';
import { TreeRow, TreeView, type TreeColumn } from '../ui/tree';

/** Cột số liệu của cây cấu trúc: ĐVT tách khỏi số lượng, số căn phải. */
const STRUCTURE_COLUMNS: readonly TreeColumn[] = [
  { id: 'quantity', header: 'Số lượng lắp', width: 88, align: 'right' },
  { id: 'unit', header: 'ĐVT', width: 56 },
  { id: 'stock', header: 'Tồn kho', width: 76, align: 'right' },
];

/** Thiết bị và mọi phần tử con cháu của nó (theo `parentId`), có chống vòng lặp. */
export function assetSubtree(root: Asset, assets: readonly Asset[]): Asset[] {
  const childrenOf = new Map<string, Asset[]>();
  for (const asset of assets) {
    if (!asset.parentId) continue;
    childrenOf.set(asset.parentId, [...(childrenOf.get(asset.parentId) ?? []), asset]);
  }
  const result: Asset[] = [];
  const seen = new Set<string>();
  const visit = (asset: Asset) => {
    if (seen.has(asset.id)) return;
    seen.add(asset.id);
    result.push(asset);
    for (const child of childrenOf.get(asset.id) ?? []) visit(child);
  };
  visit(root);
  return result;
}

/**
 * Cấu trúc của một thiết bị: chính nó và các phần tử, vật tư lắp đặt, phụ tùng bên dưới, dạng cây có cột số liệu
 * (số lượng lắp, ĐVT, tồn kho). Bấm một dòng để xem chi tiết phần tử đó.
 */
export function AssetStructurePanel({
  asset,
  assets,
  installed = [],
  onHandByCode,
  onSelectAsset,
}: {
  asset: Asset;
  assets: readonly Asset[];
  installed?: readonly InstalledMaterial[];
  /** Hàng thật trong kho, gộp mọi kho, theo mã vật tư. */
  onHandByCode?: ReadonlyMap<string, number>;
  onSelectAsset?: (id: string) => void;
}) {
  const subtree = useMemo(() => assetSubtree(asset, assets), [asset, assets]);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const installedByUnit = useMemo(() => new Map(installed.map((line) => [line.unitId, line])), [installed]);

  const nodes = useMemo(
    () => buildAssetTree(subtree, new Set(subtree.map((item) => item.id)), collapsed),
    [subtree, collapsed],
  );
  const childCountOf = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of subtree) if (item.parentId) counts.set(item.parentId, (counts.get(item.parentId) ?? 0) + 1);
    return counts;
  }, [subtree]);

  const parents = useMemo(() => new Set(childCountOf.keys()), [childCountOf]);
  const allCollapsed = parents.size > 0 && parents.size === collapsed.size;
  const toggle = (id: string) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <section className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
      <header className="flex flex-none flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3">
        <h3 className="m-0 text-sm font-bold text-slate-800">
          Cấu trúc thiết bị
          <span className="ml-2 text-xs font-normal text-slate-500">{formatNumber(subtree.length - 1)} phần tử bên dưới</span>
        </h3>
        {parents.size > 0 ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setCollapsed(allCollapsed ? new Set() : new Set(parents))}
          >
            {allCollapsed ? <ChevronsUpDown aria-hidden="true" /> : <ChevronsDownUp aria-hidden="true" />}
            {allCollapsed ? 'Mở rộng tất cả' : 'Thu gọn tất cả'}
          </Button>
        ) : null}
      </header>
      {subtree.length <= 1 ? (
        <p className="m-0 px-4 py-8 text-center text-sm text-slate-500">Thiết bị này chưa có phần tử, vật tư hay phụ tùng bên dưới.</p>
      ) : (
        <TreeView aria-label={`Cấu trúc của ${asset.name}`} columns={STRUCTURE_COLUMNS}>
          {nodes.map(({ asset: node, depth, hasChildren, expanded }) => {
            const line = installedByUnit.get(node.id);
            const onHand = line ? onHandByCode?.get(line.materialCode) : undefined;
            return (
              <TreeRow
                key={node.id}
                depth={depth}
                label={node.name}
                code={node.code}
                hasChildren={hasChildren}
                expanded={expanded}
                selected={node.id === asset.id}
                childCount={childCountOf.get(node.id)}
                onToggle={() => toggle(node.id)}
                onSelect={node.id === asset.id || !onSelectAsset ? undefined : () => onSelectAsset(node.id)}
                cells={{
                  quantity: line ? formatNumber(line.quantity) : <span className="text-slate-400">—</span>,
                  unit: line?.unit ?? <span className="text-slate-400">—</span>,
                  stock:
                    onHand === undefined ? (
                      <span className="text-slate-400">—</span>
                    ) : (
                      <span className={cn('font-semibold', onHand <= 0 ? 'text-red-700' : 'text-emerald-700')}>{formatNumber(onHand)}</span>
                    ),
                }}
              />
            );
          })}
        </TreeView>
      )}
    </section>
  );
}
