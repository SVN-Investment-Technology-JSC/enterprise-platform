'use client';

import type { ChatPerson } from '@enterprise-platform/contracts-chat';
import { OrgPeopleTree } from '@enterprise-platform/shared-ui';
import { Check, Search, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { matchesPerson } from './chat-model';
import { rankByName } from './name-rank';
import styles from './chat.module.scss';
import { ensureOrganization, useOrganizationIndex } from './people-directory';
import { UserAvatar } from './user-avatar';

/** Số người hiện ngay ở danh sách phẳng; nhiều hơn thì có nút "Hiện thêm" (công ty vài trăm người vẫn mượt). */
const FLAT_PAGE = 120;
const EMPTY: ReadonlySet<string> = new Set();

type PickMode = 'flat' | 'unit';

/** Chip người đã chọn, bỏ được từng người. */
function SelectedChips({ people, selected, onRemove }: { people: ReadonlyMap<string, ChatPerson>; selected: readonly string[]; onRemove: (id: string) => void }) {
  if (selected.length === 0) return null;
  return (
    <div className={`${styles.chips} ${styles.pickChips}`} aria-label="Người đã chọn">
      {selected.map((id) => {
        const person = people.get(id);
        const name = person?.fullName ?? 'Người dùng';
        return (
          <span key={id} className={styles.chip}>
            <UserAvatar userId={id} name={name} size={18} />
            <span className={styles.chipLabel}>{name}</span>
            <button type="button" aria-label={`Bỏ ${name}`} onClick={() => onRemove(id)}>
              <X aria-hidden="true" />
            </button>
          </span>
        );
      })}
    </div>
  );
}

/**
 * Chọn thành viên cho nhóm chat, dùng cho cả tạo nhóm và thêm thành viên vào nhóm đã có. Hai cách chọn:
 * "Theo cá nhân" (danh sách phẳng có ô tìm không dấu) và "Theo phòng ban / chức danh" (cây sơ đồ tổ chức, tích từng người
 * hoặc cả phòng ban). Người đã trong nhóm hiện mờ kèm nhãn và không chọn lại được; chính mình không có trong danh sách.
 * Là cột flex: tab, chip và ô tìm đứng trên, vùng danh sách cuộn chiếm hết chỗ còn lại.
 */
export function MemberPicker({
  people,
  me,
  locked = EMPTY,
  lockedLabel = 'Đã trong nhóm',
  selected,
  onChange,
  maxSelected,
}: {
  readonly people: readonly ChatPerson[];
  /** Id của chính mình (không hiện trong danh sách chọn). */
  readonly me: string;
  /** Id viết thường của người đã trong nhóm. */
  readonly locked?: ReadonlySet<string>;
  readonly lockedLabel?: string;
  /** Id viết thường của người đang chọn. */
  readonly selected: readonly string[];
  readonly onChange: (next: string[]) => void;
  /** Số người tối đa được chọn thêm (giới hạn thành viên nhóm trừ người đã có). */
  readonly maxSelected?: number;
}) {
  const [mode, setMode] = useState<PickMode>('flat');
  const [query, setQuery] = useState('');
  const [shown, setShown] = useState(FLAT_PAGE);
  const [notice, setNotice] = useState<string | null>(null);
  const myId = me.toLowerCase();
  const omit = useMemo(() => new Set([myId]), [myId]);
  const byId = useMemo(() => new Map(people.map((person) => [person.id.toLowerCase(), person])), [people]);
  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const { index, status } = useOrganizationIndex(mode === 'unit', omit);

  const visible = useMemo(
    () => rankByName(people.filter((person) => person.id.toLowerCase() !== myId && matchesPerson(person, query)), query, (person) => [person.fullName]),
    [people, myId, query],
  );

  const toggle = (person: ChatPerson) => {
    const id = person.id.toLowerCase();
    if (locked.has(id)) return;
    if (selectedSet.has(id)) {
      setNotice(null);
      onChange(selected.filter((entry) => entry !== id));
      return;
    }
    if (maxSelected !== undefined && selected.length >= maxSelected) {
      setNotice(`Chỉ chọn thêm được tối đa ${maxSelected} người (giới hạn thành viên của nhóm).`);
      return;
    }
    setNotice(null);
    onChange([...selected, id]);
  };
  const remove = (id: string) => {
    setNotice(null);
    onChange(selected.filter((entry) => entry !== id));
  };

  return (
    <div className={styles.memberPicker}>
      <div className={styles.pickTabs} role="tablist" aria-label="Cách chọn thành viên">
        <button type="button" role="tab" aria-selected={mode === 'flat'} className={mode === 'flat' ? `${styles.pickTab} ${styles.pickTabOn}` : styles.pickTab} onClick={() => setMode('flat')}>
          Theo cá nhân
        </button>
        <button type="button" role="tab" aria-selected={mode === 'unit'} className={mode === 'unit' ? `${styles.pickTab} ${styles.pickTabOn}` : styles.pickTab} onClick={() => setMode('unit')}>
          Theo phòng ban / chức danh
        </button>
      </div>
      <SelectedChips people={byId} selected={selected} onRemove={remove} />
      {notice ? (
        <p className={styles.pickNotice} role="alert">
          {notice}
        </p>
      ) : null}

      {mode === 'flat' ? (
        <div className={styles.pickerFill}>
          <div className={styles.pickerSearch}>
            <Search aria-hidden="true" />
            <input
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setShown(FLAT_PAGE);
              }}
              placeholder="Tìm người theo tên hoặc email (không dấu cũng được)..."
              aria-label="Tìm người"
            />
            {query ? (
              <button type="button" className={styles.pickerSearchClear} onClick={() => setQuery('')} aria-label="Xoá tìm kiếm" title="Xoá tìm kiếm">
                <X aria-hidden="true" />
              </button>
            ) : null}
          </div>
          <div className={`${styles.pickList} ${styles.pickListFill}`} role="listbox" aria-multiselectable="true" aria-label="Chọn người">
            {visible.length === 0 ? <p className={styles.emptyList}>Không có người phù hợp.</p> : null}
            {visible.slice(0, shown).map((person) => {
              const id = person.id.toLowerCase();
              const isLocked = locked.has(id);
              const on = selectedSet.has(id) || isLocked;
              return (
                <button
                  key={person.id}
                  type="button"
                  role="option"
                  aria-selected={on}
                  aria-disabled={isLocked}
                  className={isLocked ? `${styles.pickRow} ${styles.pickRowLocked}` : styles.pickRow}
                  onClick={() => toggle(person)}
                >
                  <span className={on ? `${styles.check} ${styles.checkOn}` : styles.check} aria-hidden="true">
                    {on ? <Check /> : null}
                  </span>
                  <UserAvatar userId={person.id} name={person.fullName} size={30} />
                  <div className={styles.pickInfo}>
                    <span className={styles.pickName}>{person.fullName}</span>
                    {person.email ? <small className={styles.pickEmail}>{person.email}</small> : null}
                  </div>
                  {isLocked ? <small className={styles.pickRowTag}>{lockedLabel}</small> : null}
                </button>
              );
            })}
            {visible.length > shown ? (
              <button type="button" className={styles.pickMore} onClick={() => setShown((current) => current + FLAT_PAGE)}>
                Hiện thêm {Math.min(FLAT_PAGE, visible.length - shown)} / còn {visible.length - shown} người
              </button>
            ) : null}
          </div>
        </div>
      ) : (
        <div className={styles.pickerFill}>
          {index ? (
            <OrgPeopleTree
              index={index}
              selected={selected}
              locked={locked}
              lockedLabel={lockedLabel}
              maxSelected={maxSelected}
              fill
              searchPlaceholder="Tìm phòng ban, chức danh hoặc người (không dấu cũng được)"
              renderLeading={(person) => <UserAvatar userId={person.userId} name={person.name} size={26} />}
              onChange={onChange}
            />
          ) : status === 'error' ? (
            <p className={styles.emptyList} role="alert">
              Không tải được sơ đồ tổ chức.{' '}
              <button type="button" className={styles.linkButton} onClick={() => void ensureOrganization(true)}>
                Thử lại
              </button>{' '}
              hoặc chọn theo cá nhân.
            </p>
          ) : (
            <p className={styles.emptyList}>Đang tải sơ đồ tổ chức…</p>
          )}
        </div>
      )}
    </div>
  );
}
