'use client';

import { APPROVAL_FLOW_ORG_LIMIT, type ApprovalFlowOptions } from '@enterprise-platform/contracts-crm';
import { Briefcase, Building2, ChevronDown, ChevronRight, Search, X } from 'lucide-react';
import { useMemo, useState, type ReactElement } from 'react';
import { foldSearch } from '../settings/settings.model';
import local from './approval-flows.module.scss';

type Unit = ApprovalFlowOptions['units'][number];
type Position = ApprovalFlowOptions['positions'][number];

interface Tree {
  readonly roots: readonly Unit[];
  readonly childrenOf: ReadonlyMap<string, readonly Unit[]>;
  readonly positionsOf: ReadonlyMap<string, readonly Position[]>;
  readonly pathOf: (unitId: string) => string;
  /** Nhãn đầy đủ của một nút (đơn vị: đường dẫn cha › con; chức danh: tên kèm đơn vị). */
  readonly labelOf: (id: string) => string | undefined;
}

/** Cây đơn vị (kèm chức danh của đơn vị) dựng từ danh mục tổ chức; đơn vị mồ côi (cha không có trong danh mục) làm gốc. */
export function buildOrgTree(catalog: Pick<ApprovalFlowOptions, 'units' | 'positions'> | undefined): Tree {
  const units = catalog?.units ?? [];
  const positions = catalog?.positions ?? [];
  const byId = new Map(units.map((unit) => [unit.id, unit]));
  const childrenOf = new Map<string, Unit[]>();
  const roots: Unit[] = [];
  for (const unit of units) {
    if (unit.parentId && byId.has(unit.parentId)) childrenOf.set(unit.parentId, [...(childrenOf.get(unit.parentId) ?? []), unit]);
    else roots.push(unit);
  }
  const positionsOf = new Map<string, Position[]>();
  for (const position of positions) {
    if (position.unitId) positionsOf.set(position.unitId, [...(positionsOf.get(position.unitId) ?? []), position]);
  }
  const pathOf = (unitId: string): string => {
    const names: string[] = [];
    const seen = new Set<string>();
    let cursor: Unit | undefined = byId.get(unitId);
    while (cursor && !seen.has(cursor.id)) {
      seen.add(cursor.id);
      names.unshift(cursor.name);
      cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
    }
    return names.join(' › ');
  };
  const positionById = new Map(positions.map((position) => [position.id, position]));
  const labelOf = (id: string) => {
    if (byId.has(id)) return pathOf(id);
    const position = positionById.get(id);
    return position ? (position.unitName ? `${position.name} (${position.unitName})` : position.name) : undefined;
  };
  return { roots, childrenOf, positionsOf, pathOf, labelOf };
}

/**
 * Bộ chọn đơn vị, chức danh dạng cây có tìm kiếm (không dấu) cho điều kiện "Người tạo / Người phụ trách thuộc": mỗi mục đã chọn là
 * một chip có nút bỏ; bấm "Chọn đơn vị, chức danh" mở cây, tích đơn vị hay chức danh để thêm. Đơn vị tính cả các đơn vị con.
 */
export function OrgNodePicker({
  catalog,
  value,
  labels,
  disabled,
  onChange,
}: {
  catalog: ApprovalFlowOptions | undefined;
  value: readonly string[];
  /** Nhãn đã lưu của các mục (dùng khi danh mục không còn mục đó). */
  labels?: Readonly<Record<string, string>>;
  disabled?: boolean;
  onChange: (value: string[], labels: Record<string, string>) => void;
}) {
  const tree = useMemo(() => buildOrgTree(catalog), [catalog]);
  const [open, setOpen] = useState(false);
  const [term, setTerm] = useState('');
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set(tree.roots.map((unit) => unit.id)));
  const needle = foldSearch(term);
  const picked = new Set(value);
  const labelFor = (id: string) => tree.labelOf(id) ?? labels?.[id] ?? id;

  const toggle = (id: string) => {
    const next = picked.has(id) ? value.filter((item) => item !== id) : [...value, id];
    if (next.length > APPROVAL_FLOW_ORG_LIMIT) return;
    onChange(next, Object.fromEntries(next.map((item) => [item, labelFor(item)])));
  };

  /** Đơn vị có hiện không khi tìm: chính nó, chức danh của nó hoặc đơn vị con khớp. */
  const matches = (unit: Unit): boolean =>
    !needle ||
    foldSearch(unit.name).includes(needle) ||
    (tree.positionsOf.get(unit.id) ?? []).some((position) => foldSearch(position.name).includes(needle)) ||
    (tree.childrenOf.get(unit.id) ?? []).some(matches);

  const renderUnit = (unit: Unit, depth: number): ReactElement | null => {
    if (!matches(unit)) return null;
    const children = tree.childrenOf.get(unit.id) ?? [];
    const positions = (tree.positionsOf.get(unit.id) ?? []).filter((position) => !needle || foldSearch(position.name).includes(needle) || foldSearch(unit.name).includes(needle));
    const isOpen = needle ? true : expanded.has(unit.id);
    const hasChildren = children.length > 0 || positions.length > 0;
    return (
      <li key={unit.id}>
        <div className={local.treeRow} style={{ paddingLeft: 8 + depth * 16 }}>
          <button
            type="button"
            className={local.treeToggle}
            aria-label={isOpen ? `Thu gọn ${unit.name}` : `Mở ${unit.name}`}
            disabled={!hasChildren}
            onClick={() => setExpanded((current) => (current.has(unit.id) ? new Set([...current].filter((id) => id !== unit.id)) : new Set([...current, unit.id])))}
          >
            {hasChildren ? isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} /> : null}
          </button>
          <label className={local.treeLabel}>
            <input type="checkbox" checked={picked.has(unit.id)} onChange={() => toggle(unit.id)} />
            <Building2 size={13} aria-hidden /> {unit.name}
          </label>
        </div>
        {isOpen ? (
          <ul className={local.treeList}>
            {positions.map((position) => (
              <li key={position.id}>
                <div className={local.treeRow} style={{ paddingLeft: 8 + (depth + 1) * 16 + 20 }}>
                  <label className={local.treeLabel}>
                    <input type="checkbox" checked={picked.has(position.id)} onChange={() => toggle(position.id)} />
                    <Briefcase size={13} aria-hidden /> {position.name}
                  </label>
                </div>
              </li>
            ))}
            {children.map((child) => renderUnit(child, depth + 1))}
          </ul>
        ) : null}
      </li>
    );
  };

  return (
    <div className={local.orgPicker}>
      {value.length ? (
        <div className={local.chips}>
          {value.map((id) => (
            <span key={id} className={`${local.chip} ${local.chipWide}`} title={labelFor(id)}>
              {labelFor(id)}
              {disabled ? null : (
                <button type="button" aria-label={`Bỏ ${labelFor(id)}`} onClick={() => toggle(id)}>
                  <X size={12} />
                </button>
              )}
            </span>
          ))}
        </div>
      ) : null}
      {disabled ? null : (
        <button type="button" className={local.pickerButton} aria-expanded={open} onClick={() => setOpen((current) => !current)}>
          {open ? 'Đóng cây tổ chức' : 'Chọn đơn vị, chức danh'}
          {value.length >= APPROVAL_FLOW_ORG_LIMIT ? ` (đã đủ ${APPROVAL_FLOW_ORG_LIMIT})` : ''}
        </button>
      )}
      {open && !disabled ? (
        <div className={local.treePanel}>
          <label className={local.treeSearch}>
            <Search size={14} aria-hidden />
            <input value={term} placeholder="Tìm đơn vị, chức danh (không dấu cũng được)" aria-label="Tìm đơn vị, chức danh" onChange={(event) => setTerm(event.target.value)} />
          </label>
          <ul className={local.treeList} aria-label="Cây tổ chức">
            {tree.roots.map((unit) => renderUnit(unit, 0))}
          </ul>
          {!tree.roots.length ? <span className={local.hint}>Chưa có sơ đồ tổ chức.</span> : null}
        </div>
      ) : null}
    </div>
  );
}
