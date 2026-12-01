'use client';

import { ChevronDown, ChevronRight, Search } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  allUnitIds,
  filterPeople,
  filterUnits,
  togglePerson,
  toggleUnit,
  unitCheckState,
  unitUserIds,
  type PeopleIndex,
  type TreePerson,
  type TreeUnit,
} from './people-tree-model';
import styles from './people-picker.module.css';

function TriCheckbox({ state, label, onChange }: { readonly state: 'none' | 'some' | 'all'; readonly label: string; readonly onChange: () => void }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = state === 'some';
  }, [state]);
  return <input ref={ref} type="checkbox" aria-label={label} checked={state === 'all'} onChange={onChange} />;
}

/**
 * Cây đơn vị và người (tab "Tất cả" của ô chọn người): tích đơn vị là chọn mọi người trong đơn vị đó và đơn vị con
 * (đơn vị hiện trạng thái một phần khi mới chọn một số người), có ô tìm kiếm và đếm số người mỗi đơn vị.
 */
export function PeopleTree({
  index,
  selected,
  locked,
  onChange,
}: {
  readonly index: PeopleIndex;
  readonly selected: readonly string[];
  /** Người đã giữ vai trò khác: hiện mờ, không chọn thêm ở đây. */
  readonly locked: ReadonlySet<string>;
  readonly onChange: (next: string[]) => void;
}) {
  const [term, setTerm] = useState('');
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(index.roots.map((unit) => unit.id)));
  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const searching = term.trim().length > 0;
  const roots = useMemo(() => filterUnits(index.roots, term), [index.roots, term]);
  const loose = useMemo(() => filterPeople(index.unassigned, term), [index.unassigned, term]);
  const shown = useMemo(() => (searching ? new Set(allUnitIds(roots)) : open), [searching, roots, open]);

  const toggleOpen = (id: string) =>
    setOpen((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const personRow = (person: TreePerson, depth: number) => (
    <label key={person.userId} className={styles.personRow} style={{ paddingLeft: 12 + depth * 18 }}>
      <input type="checkbox" checked={selectedSet.has(person.userId)} disabled={locked.has(person.userId)} onChange={() => onChange(togglePerson(person.userId, selected))} />
      <span className={styles.personName}>{person.name}</span>
      {locked.has(person.userId) ? <span className={styles.personMeta}>Đã chọn ở vai trò khác</span> : person.positionName ? <span className={styles.personMeta}>{person.positionName}</span> : null}
    </label>
  );

  const unitRow = (unit: TreeUnit, depth: number): ReactNode => {
    const expanded = shown.has(unit.id);
    const state = unitCheckState(unit, selectedSet, locked);
    const picked = unitUserIds(unit, locked).filter((id) => selectedSet.has(id)).length;
    return (
      <div key={unit.id} role="treeitem" aria-expanded={expanded} aria-selected={state === 'all'}>
        <div className={styles.unitRow} style={{ paddingLeft: 4 + depth * 18 }}>
          <button type="button" className={styles.expandBtn} aria-label={expanded ? `Thu gọn ${unit.name}` : `Mở ${unit.name}`} onClick={() => toggleOpen(unit.id)}>
            {expanded ? <ChevronDown size={15} aria-hidden /> : <ChevronRight size={15} aria-hidden />}
          </button>
          <label className={styles.unitLabel}>
            <TriCheckbox state={state} label={`Chọn cả đơn vị ${unit.name}`} onChange={() => onChange(toggleUnit(unit, selected, locked))} />
            <strong>{unit.name}</strong>
            <span className={styles.count}>{picked > 0 ? `${picked}/${unit.total}` : unit.total}</span>
          </label>
        </div>
        {expanded ? (
          <div role="group">
            {unit.children.map((child) => unitRow(child, depth + 1))}
            {unit.people.map((person) => personRow(person, depth + 1))}
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <div className={styles.treeWrap}>
      <div className={styles.searchBox}>
        <Search size={15} aria-hidden />
        <input value={term} onChange={(event) => setTerm(event.target.value)} placeholder="Tìm đơn vị hoặc người (không dấu cũng được)" aria-label="Tìm đơn vị hoặc người" />
      </div>
      <div className={styles.treeScroll} role="tree" aria-label="Cây đơn vị">
        {roots.map((unit) => unitRow(unit, 0))}
        {loose.length > 0 ? (
          <div className={styles.looseBlock}>
            <div className={styles.looseTitle}>Chưa có đơn vị</div>
            {loose.map((person) => personRow(person, 0))}
          </div>
        ) : null}
        {roots.length === 0 && loose.length === 0 ? <p className={styles.empty}>Không tìm thấy kết quả.</p> : null}
      </div>
    </div>
  );
}
