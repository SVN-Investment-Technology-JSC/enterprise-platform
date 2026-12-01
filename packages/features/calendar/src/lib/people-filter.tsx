'use client';

import type { CalendarPerson } from '@enterprise-platform/contracts-calendar';
import { ChevronDown, Search, Users } from 'lucide-react';
import { useMemo, useState } from 'react';
import { groupPeople, peopleFilterLabel, toggleMany } from './filter-model';
import { PopoverButton } from './popover';
import styles from './calendar-ui.module.css';

function fold(value: string): string {
  return value.normalize('NFD').replace(/\p{Diacritic}/gu, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase();
}

/**
 * Bộ lọc "Tất cả lịch": chọn những người cần xem lịch. Nhân viên thường chỉ có mình nên hiện nhãn tĩnh; quản lý chọn nhiều
 * người theo nhóm "Tôi", "Cấp dưới", "Người khác" (tích cả nhóm, tìm theo tên không dấu).
 */
export function PeopleFilter({
  people,
  selfUserId,
  selected,
  onChange,
}: {
  readonly people: readonly CalendarPerson[];
  readonly selfUserId: string;
  readonly selected: readonly string[];
  readonly onChange: (next: string[]) => void;
}) {
  const [term, setTerm] = useState('');
  const groups = useMemo(() => {
    const needle = fold(term.trim());
    return groupPeople(people)
      .map((group) => ({ ...group, people: needle ? group.people.filter((person) => fold(`${person.name} ${person.positionName ?? ''} ${person.unitName ?? ''}`).includes(needle)) : group.people }))
      .filter((group) => group.people.length > 0);
  }, [people, term]);

  if (people.length <= 1) return <span className={styles.staticLabel}>Lịch của tôi</span>;
  const label = peopleFilterLabel(selected, people, selfUserId);
  const commit = (next: string[]) => onChange(next.length > 0 ? next : [selfUserId]);
  return (
    <PopoverButton
      label={
        <>
          <Users size={15} aria-hidden /> {label} <ChevronDown size={14} aria-hidden />
        </>
      }
      buttonClassName={styles.filterBtn}
      width={340}
      ariaLabel="Chọn người xem lịch"
    >
      {() => (
        <div className={styles.popBody}>
          <div className={styles.searchBox}>
            <Search size={15} aria-hidden />
            <input value={term} onChange={(event) => setTerm(event.target.value)} placeholder="Tìm người (không dấu cũng được)" aria-label="Tìm người" autoFocus />
          </div>
          <div className={styles.popActions}>
            <button type="button" className={styles.linkBtn} onClick={() => commit(people.map((person) => person.userId))}>
              Chọn tất cả
            </button>
            <button type="button" className={styles.linkBtn} onClick={() => commit([selfUserId])}>
              Chỉ mình tôi
            </button>
          </div>
          <div className={styles.popScroll}>
            {groups.length === 0 ? <p className={styles.popEmpty}>Không tìm thấy ai.</p> : null}
            {groups.map((group) => {
              const ids = group.people.map((person) => person.userId);
              const count = ids.filter((id) => selected.includes(id)).length;
              return (
                <div key={group.id} className={styles.popGroup}>
                  <label className={styles.popGroupHead}>
                    <input
                      type="checkbox"
                      checked={count === ids.length}
                      ref={(node) => {
                        if (node) node.indeterminate = count > 0 && count < ids.length;
                      }}
                      onChange={() => commit(toggleMany(selected, ids))}
                    />
                    <strong>{group.label}</strong>
                    <span className={styles.count}>{ids.length}</span>
                  </label>
                  {group.people.map((person) => (
                    <label key={person.userId} className={styles.popRow}>
                      <input type="checkbox" checked={selected.includes(person.userId)} onChange={() => commit(toggleMany(selected, [person.userId]))} />
                      <span className={styles.personName}>{person.name}</span>
                      <span className={styles.personMeta}>{[person.positionName, person.unitName].filter(Boolean).join(' - ')}</span>
                    </label>
                  ))}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </PopoverButton>
  );
}
