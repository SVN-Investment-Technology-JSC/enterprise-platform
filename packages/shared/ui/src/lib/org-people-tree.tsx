'use client';

import { ChevronDown, ChevronRight, Search } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  allUnitIds,
  filterPeople,
  filterUnits,
  togglePerson,
  toggleUnit,
  unitUserIds,
  type PeopleIndex,
  type TreePerson,
  type TreeUnit,
  type UnitCheckState,
} from './org-people-tree-model';
import styles from './org-people-tree.module.css';

/** Số người hiện ngay trong một đơn vị; đơn vị lớn hơn có nút "Hiện thêm" để không dựng hàng trăm dòng một lúc. */
const PEOPLE_PAGE = 100;

const EMPTY_SET: ReadonlySet<string> = new Set();

function TriCheckbox({ state, label, onChange }: { readonly state: UnitCheckState; readonly label: string; readonly onChange: () => void }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = state === 'some';
  }, [state]);
  return <input ref={ref} type="checkbox" aria-label={label} checked={state === 'all'} onChange={onChange} />;
}

function useOpenState(initial: () => ReadonlySet<string>) {
  const [open, setOpen] = useState<ReadonlySet<string>>(initial);
  const [extra, setExtra] = useState<Readonly<Record<string, number>>>({});
  const toggleOpen = (id: string) =>
    setOpen((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const showMore = (id: string) => setExtra((current) => ({ ...current, [id]: (current[id] ?? 0) + PEOPLE_PAGE }));
  const limitOf = (id: string) => PEOPLE_PAGE + (extra[id] ?? 0);
  return { open, toggleOpen, showMore, limitOf };
}

/** Id các đơn vị thu gọn mặc định: chỉ mở đơn vị gốc; nhánh sâu thu lại cho gọn. */
const rootsOpen = (index: PeopleIndex) => new Set(index.roots.map((unit) => unit.id));

export interface OrgPeopleTreeProps {
  readonly index: PeopleIndex;
  readonly selected: readonly string[];
  /** Người không chọn được ở đây (đã giữ vai trò khác, đã trong nhóm...): hiện mờ kèm `lockedLabel`. */
  readonly locked?: ReadonlySet<string>;
  readonly lockedLabel?: string;
  /** Số người tối đa được chọn; chọn thêm làm vượt thì chặn hẳn và báo rõ (không chọn một phần âm thầm). */
  readonly maxSelected?: number;
  readonly searchPlaceholder?: string;
  /** Khung cha có chiều cao cố định: danh sách chiếm hết chỗ còn lại (bảng chọn người của Lịch). */
  readonly fill?: boolean;
  /** Phần đứng trước tên người (ảnh đại diện). */
  readonly renderLeading?: (person: TreePerson) => ReactNode;
  readonly onChange: (next: string[]) => void;
}

/**
 * Cây sơ đồ tổ chức để chọn người: tích đơn vị là chọn mọi người trong đơn vị đó và đơn vị con (trạng thái một phần khi
 * mới chọn một số người), số "đã chọn/tổng" mỗi đơn vị, tìm không dấu tự mở nhánh chứa kết quả, mục "Chưa có đơn vị".
 * Chỉ dựng DOM của nhánh đang mở; đơn vị đông người có nút "Hiện thêm".
 */
export function OrgPeopleTree({
  index,
  selected,
  locked = EMPTY_SET,
  lockedLabel = 'Đã chọn ở vai trò khác',
  maxSelected,
  searchPlaceholder = 'Tìm đơn vị hoặc người (không dấu cũng được)',
  fill = false,
  renderLeading,
  onChange,
}: OrgPeopleTreeProps) {
  const [term, setTerm] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const { open, toggleOpen, showMore, limitOf } = useOpenState(() => rootsOpen(index));
  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const searching = term.trim().length > 0;
  const roots = useMemo(() => filterUnits(index.roots, term), [index.roots, term]);
  const loose = useMemo(() => filterPeople(index.unassigned, term), [index.unassigned, term]);
  const shown = useMemo(() => (searching ? new Set(allUnitIds(roots)) : open), [searching, roots, open]);
  /** Người chọn được của từng đơn vị (đã bỏ người khoá), tính một lần cho cây đang hiện. */
  const idsByUnit = useMemo(() => {
    const map = new Map<TreeUnit, readonly string[]>();
    const visit = (unit: TreeUnit) => {
      map.set(unit, unitUserIds(unit, locked));
      unit.children.forEach(visit);
    };
    roots.forEach(visit);
    return map;
  }, [roots, locked]);

  const commit = (next: string[], added: number, what: string) => {
    if (maxSelected !== undefined && added > 0 && next.length > maxSelected) {
      setNotice(
        `Không chọn được ${what}: tối đa ${maxSelected} người, đang chọn ${selected.length} và cần thêm ${added}. Hãy chọn từng người hoặc đơn vị nhỏ hơn.`,
      );
      return;
    }
    setNotice(null);
    onChange(next);
  };

  const personRow = (person: TreePerson, depth: number) => {
    const isLocked = locked.has(person.userId);
    return (
      <label key={person.userId} className={isLocked ? `${styles.personRow} ${styles.personRowLocked}` : styles.personRow} style={{ paddingLeft: 12 + depth * 18 }}>
        <input
          type="checkbox"
          checked={selectedSet.has(person.userId) || isLocked}
          disabled={isLocked}
          onChange={() => {
            const adding = !selectedSet.has(person.userId);
            commit(togglePerson(person.userId, selected), adding ? 1 : 0, person.name);
          }}
        />
        {renderLeading ? renderLeading(person) : null}
        <span className={styles.personName}>{person.name}</span>
        {isLocked ? <span className={styles.personMeta}>{lockedLabel}</span> : person.positionName ? <span className={styles.personMeta}>{person.positionName}</span> : null}
      </label>
    );
  };

  const peopleOf = (unitId: string, people: readonly TreePerson[], depth: number) => {
    const limit = limitOf(unitId);
    return (
      <>
        {people.slice(0, limit).map((person) => personRow(person, depth))}
        {people.length > limit ? (
          <button type="button" className={styles.more} style={{ marginLeft: depth * 18 }} onClick={() => showMore(unitId)}>
            Hiện thêm {Math.min(PEOPLE_PAGE, people.length - limit)} / còn {people.length - limit} người
          </button>
        ) : null}
      </>
    );
  };

  const unitRow = (unit: TreeUnit, depth: number): ReactNode => {
    const expanded = shown.has(unit.id);
    const ids = idsByUnit.get(unit) ?? [];
    const picked = ids.filter((id) => selectedSet.has(id)).length;
    const state: UnitCheckState = ids.length === 0 || picked === 0 ? 'none' : picked === ids.length ? 'all' : 'some';
    return (
      <div key={unit.id} role="treeitem" aria-expanded={expanded} aria-selected={state === 'all'}>
        <div className={styles.unitRow} style={{ paddingLeft: 4 + depth * 18 }}>
          <button type="button" className={styles.expandBtn} aria-label={expanded ? `Thu gọn ${unit.name}` : `Mở ${unit.name}`} onClick={() => toggleOpen(unit.id)}>
            {expanded ? <ChevronDown size={15} aria-hidden /> : <ChevronRight size={15} aria-hidden />}
          </button>
          <label className={styles.unitLabel}>
            <TriCheckbox
              state={state}
              label={`Chọn cả đơn vị ${unit.name}`}
              onChange={() => {
                const next = toggleUnit(unit, selected, locked);
                commit(next, state === 'all' ? 0 : next.length - selected.length, `cả đơn vị ${unit.name}`);
              }}
            />
            <strong>{unit.name}</strong>
            <span className={styles.count}>{picked > 0 ? `${picked}/${unit.total}` : unit.total}</span>
          </label>
        </div>
        {expanded ? (
          <div role="group">
            {unit.children.map((child) => unitRow(child, depth + 1))}
            {peopleOf(unit.id, unit.people, depth + 1)}
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <div className={fill ? `${styles.treeWrap} ${styles.fill}` : styles.treeWrap}>
      <div className={styles.searchBox}>
        <Search size={15} aria-hidden />
        <input value={term} onChange={(event) => setTerm(event.target.value)} placeholder={searchPlaceholder} aria-label="Tìm đơn vị hoặc người" />
      </div>
      {notice ? (
        <p className={styles.notice} role="alert">
          {notice}
        </p>
      ) : null}
      <div className={styles.treeScroll} role="tree" aria-label="Cây đơn vị">
        {roots.map((unit) => unitRow(unit, 0))}
        {loose.length > 0 ? (
          <div className={styles.looseBlock}>
            <div className={styles.looseTitle}>Chưa có đơn vị</div>
            {peopleOf('__loose__', loose, 0)}
          </div>
        ) : null}
        {roots.length === 0 && loose.length === 0 ? <p className={styles.empty}>Không tìm thấy kết quả.</p> : null}
      </div>
    </div>
  );
}


export interface OrgPeopleBrowserProps {
  /** Cây đã chỉ giữ những người cần xem (xem `pruneUnitsToIds`). */
  readonly units: readonly TreeUnit[];
  /** Người chưa có đơn vị. */
  readonly loose: readonly TreePerson[];
  readonly renderPerson: (person: TreePerson) => ReactNode;
  /** Mở sẵn mọi đơn vị (danh sách ít người) thay vì chỉ đơn vị gốc. */
  readonly openAll?: boolean;
}

/** Xem người theo phòng ban (không có ô chọn): đơn vị thu gọn được, hiện số người; dòng người do nơi dùng vẽ. */
export function OrgPeopleBrowser({ units, loose, renderPerson, openAll = false }: OrgPeopleBrowserProps) {
  const { open, toggleOpen, showMore, limitOf } = useOpenState(() => new Set(openAll ? allUnitIds(units) : units.map((unit) => unit.id)));
  const peopleOf = (unitId: string, people: readonly TreePerson[]) => {
    const limit = limitOf(unitId);
    return (
      <>
        {people.slice(0, limit).map((person) => (
          <div key={person.userId} className={styles.readonlyRow}>
            {renderPerson(person)}
          </div>
        ))}
        {people.length > limit ? (
          <button type="button" className={styles.more} onClick={() => showMore(unitId)}>
            Hiện thêm {Math.min(PEOPLE_PAGE, people.length - limit)} / còn {people.length - limit} người
          </button>
        ) : null}
      </>
    );
  };
  const unitRow = (unit: TreeUnit, depth: number): ReactNode => {
    const expanded = open.has(unit.id);
    return (
      <div key={unit.id} role="treeitem" aria-expanded={expanded}>
        <div className={styles.unitRow} style={{ paddingLeft: 4 + depth * 18 }}>
          <button type="button" className={styles.expandBtn} aria-label={expanded ? `Thu gọn ${unit.name}` : `Mở ${unit.name}`} onClick={() => toggleOpen(unit.id)}>
            {expanded ? <ChevronDown size={15} aria-hidden /> : <ChevronRight size={15} aria-hidden />}
          </button>
          <strong className={styles.unitLabel} onClick={() => toggleOpen(unit.id)}>
            {unit.name}
            <span className={styles.count}>{unit.total}</span>
          </strong>
        </div>
        {expanded ? (
          <div role="group" style={{ paddingLeft: (depth + 1) * 18 }}>
            {unit.children.map((child) => unitRow(child, depth + 1))}
            {peopleOf(unit.id, unit.people)}
          </div>
        ) : null}
      </div>
    );
  };
  return (
    <div role="tree" aria-label="Thành viên theo phòng ban">
      {units.map((unit) => unitRow(unit, 0))}
      {loose.length > 0 ? (
        <div className={styles.looseBlock}>
          <div className={styles.looseTitle}>
            Chưa có đơn vị <span className={styles.count}>{loose.length}</span>
          </div>
          {peopleOf('__loose__', loose)}
        </div>
      ) : null}
      {units.length === 0 && loose.length === 0 ? <p className={styles.empty}>Chưa có ai.</p> : null}
    </div>
  );
}
