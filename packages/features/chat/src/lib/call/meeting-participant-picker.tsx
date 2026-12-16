'use client';

import type { ChatOrgUnit } from '@enterprise-platform/contracts-chat';
import { OrgPeopleTree, type PeopleIndex, type TreePerson } from '@enterprise-platform/shared-ui';
import { ChevronDown, ChevronRight, Search, UserPlus, Users, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useChat } from '../chat-context';
import styles from '../chat.module.scss';
import { Shell } from '../conversation-dialogs';
import { ensureOrganization, useOrganization, useOrganizationIndex, usePeople } from '../people-directory';
import {
  addAll,
  filterPeopleList,
  filterPositions,
  groupCheck,
  groupSelection,
  inviteeIds,
  positionGroups,
  removeAll,
  toggleGroup,
  type GroupCheck,
  type SelectionChip,
} from './meeting-participants-model';

/** Số người mời tối đa của một cuộc họp (`MEETING_PARTICIPANTS_MAX` của máy chủ). */
export const MEETING_PARTICIPANTS_LIMIT = 200;

/** Chức danh · đơn vị (phòng ban) của một người theo sơ đồ tổ chức dùng chung của chat; chưa có dữ liệu thì rỗng. */
export function useRoleOf(): (userId: string) => string {
  const { data } = useOrganization(true);
  const placements = useMemo(() => new Map((data?.placements ?? []).map((entry) => [entry.userId.toLowerCase(), entry])), [data]);
  const units = useMemo(() => new Map((data?.units ?? []).map((unit: ChatOrgUnit) => [unit.id, unit.name])), [data]);
  return useCallback(
    (userId: string) => {
      const placement = placements.get(userId.toLowerCase());
      const unit = placement?.unitId ? units.get(placement.unitId) : undefined;
      return [placement?.positionName, unit].filter((part): part is string => Boolean(part && part.trim())).join(' · ');
    },
    [placements, units],
  );
}

/** Ô tích ba trạng thái (một phần = gạch ngang). */
function TriCheck({ state, label, onChange }: { readonly state: GroupCheck; readonly label: string; readonly onChange: () => void }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = state === 'some';
  }, [state]);
  return <input ref={ref} type="checkbox" aria-label={label} checked={state === 'all'} onChange={onChange} />;
}

function SearchBox({ value, placeholder, label, onChange }: { readonly value: string; readonly placeholder: string; readonly label: string; readonly onChange: (value: string) => void }) {
  return (
    <div className={styles.pickerSearch}>
      <Search aria-hidden="true" />
      <input value={value} placeholder={placeholder} aria-label={label} onChange={(event) => onChange(event.target.value)} />
      {value ? (
        <button type="button" className={styles.pickerSearchClear} onClick={() => onChange('')} aria-label="Xoá tìm kiếm" title="Xoá tìm kiếm">
          <X aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}

/** Tab "Chức danh": tích một chức danh là chọn mọi người giữ chức danh đó; mở để chọn/bớt từng người; chọn tất cả kết quả lọc. */
function PositionsTab({ index, picked, onChange }: { readonly index: PeopleIndex; readonly picked: readonly string[]; readonly onChange: (ids: string[]) => void }) {
  const [term, setTerm] = useState('');
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const groups = useMemo(() => positionGroups(index), [index]);
  const shown = filterPositions(groups, term);
  const set = new Set(picked);
  const shownIds = [...new Set(shown.flatMap((group) => group.ids))];
  return (
    <div className={styles.pickerFill}>
      <div className={styles.meetingPickBar}>
        <SearchBox value={term} placeholder="Tìm chức danh" label="Tìm chức danh" onChange={setTerm} />
        <button type="button" className={styles.meetingSecondary} disabled={shownIds.length === 0} onClick={() => onChange(addAll(picked, shownIds))}>
          Chọn tất cả ({shownIds.length})
        </button>
      </div>
      <div className={`${styles.pickList} ${styles.pickListFill}`} role="tree" aria-label="Chức danh">
        {shown.length === 0 ? <p className={styles.emptyList}>Không có chức danh phù hợp.</p> : null}
        {shown.map((group) => {
          const expanded = open.has(group.name);
          return (
            <div key={group.name} role="treeitem" aria-expanded={expanded} aria-selected={groupCheck(group.ids, set) === 'all'}>
              <div className={styles.meetingPickGroup}>
                <button
                  type="button"
                  className={styles.meetingIconButton}
                  aria-label={expanded ? `Thu gọn ${group.name}` : `Mở ${group.name}`}
                  onClick={() =>
                    setOpen((current) => {
                      const next = new Set(current);
                      if (next.has(group.name)) next.delete(group.name);
                      else next.add(group.name);
                      return next;
                    })
                  }
                >
                  {expanded ? <ChevronDown aria-hidden="true" size={15} /> : <ChevronRight aria-hidden="true" size={15} />}
                </button>
                <label>
                  <TriCheck state={groupCheck(group.ids, set)} label={`Chọn chức danh ${group.name}`} onChange={() => onChange(toggleGroup(picked, group.ids))} />
                  <strong>{group.name}</strong>
                  <small>
                    {group.ids.filter((id) => set.has(id)).length}/{group.ids.length} người
                  </small>
                </label>
              </div>
              {expanded ? (
                <ul className={styles.meetingPickPeople}>
                  {group.ids.map((id) => {
                    const person = index.byId.get(id);
                    return (
                      <li key={id}>
                        <label>
                          <input type="checkbox" checked={set.has(id)} onChange={() => onChange(set.has(id) ? removeAll(picked, [id]) : addAll(picked, [id]))} />
                          {person?.name ?? 'Người dùng'}
                        </label>
                      </li>
                    );
                  })}
                </ul>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Tab "Cá nhân": tìm không dấu theo tên/chức danh, chọn tất cả kết quả lọc, tích từng người. */
function PeopleTab({ people, picked, roleOf, onChange }: { readonly people: readonly TreePerson[]; readonly picked: readonly string[]; readonly roleOf: (id: string) => string; readonly onChange: (ids: string[]) => void }) {
  const [term, setTerm] = useState('');
  const shown = filterPeopleList(people, term);
  const set = new Set(picked);
  const ids = shown.map((person) => person.userId);
  return (
    <div className={styles.pickerFill}>
      <div className={styles.meetingPickBar}>
        <SearchBox value={term} placeholder="Tìm theo tên hoặc chức danh" label="Tìm người" onChange={setTerm} />
        <button type="button" className={styles.meetingSecondary} disabled={ids.length === 0} onClick={() => onChange(addAll(picked, ids))}>
          Chọn tất cả ({ids.length})
        </button>
      </div>
      <div className={`${styles.pickList} ${styles.pickListFill}`} role="listbox" aria-multiselectable="true" aria-label="Chọn người">
        {shown.length === 0 ? <p className={styles.emptyList}>Không có người phù hợp.</p> : null}
        {shown.map((person) => {
          const role = roleOf(person.userId);
          return (
            <label key={person.userId} className={styles.meetingPickPerson}>
              <input type="checkbox" checked={set.has(person.userId)} onChange={() => onChange(set.has(person.userId) ? removeAll(picked, [person.userId]) : addAll(picked, [person.userId]))} />
              <span>
                <strong>{person.name}</strong>
                {role ? <small>{role}</small> : null}
              </span>
            </label>
          );
        })}
      </div>
    </div>
  );
}

type PickTab = 'unit' | 'position' | 'person';

/**
 * Bảng chọn người tham gia HÀNG LOẠT: "Phòng ban" (mặc định: cây sơ đồ tổ chức, tích cả phòng ban kèm phòng con, mở/thu), "Chức danh" (tích cả chức
 * danh), "Cá nhân" (tìm + chọn tất cả kết quả). Có "Bỏ chọn tất cả" và số người sẽ được mời (đã bỏ trùng, bỏ chính mình, chỉ người đang hoạt động).
 * Bấm ra ngoài hay "Huỷ" thì giữ nguyên lựa chọn cũ.
 */
export function ParticipantPickerDialog({ selected, onDone, onClose }: { readonly selected: readonly string[]; readonly onDone: (ids: string[]) => void; readonly onClose: () => void }) {
  const { me } = useChat();
  const { people } = usePeople();
  const myId = me.userId.toLowerCase();
  const omit = useMemo(() => new Set([myId]), [myId]);
  const { index, status } = useOrganizationIndex(true, omit);
  const roleOf = useRoleOf();
  const [tab, setTab] = useState<PickTab>('unit');
  const [picked, setPicked] = useState<string[]>(() => selected.map((id) => id.toLowerCase()));
  const active = useMemo(() => new Set(people.map((person) => person.id.toLowerCase())), [people]);
  // Danh bạ phẳng (khi chưa có sơ đồ tổ chức vẫn chọn được theo cá nhân).
  const flat = useMemo<TreePerson[]>(
    () => (index ? [...index.byId.values()] : people.filter((person) => person.id.toLowerCase() !== myId).map((person) => ({ userId: person.id.toLowerCase(), name: person.fullName, positionName: null }))),
    [index, people, myId],
  );
  const invitees = inviteeIds(picked, myId, people.length > 0 ? active : undefined);
  const over = invitees.length > MEETING_PARTICIPANTS_LIMIT;
  const tabs: readonly { readonly id: PickTab; readonly label: string }[] = [
    { id: 'unit', label: 'Phòng ban' },
    { id: 'position', label: 'Chức danh' },
    { id: 'person', label: 'Cá nhân' },
  ];
  return (
    <Shell
      labelId="meeting-participants-picker"
      title="Chọn người tham gia"
      onClose={onClose}
      className={styles.dialogWide}
      foot={
        <div className={styles.dialogFoot}>
          <span className={over ? `${styles.footInfo} ${styles.danger}` : styles.footInfo} role="status">
            {picked.length === 0
              ? 'Chưa chọn ai'
              : over
                ? `Sẽ mời ${invitees.length} người, vượt giới hạn ${MEETING_PARTICIPANTS_LIMIT}`
                : `Đã chọn ${picked.length} · sẽ mời ${invitees.length} người`}
          </span>
          <button type="button" className={styles.ghost} onClick={onClose}>
            Huỷ
          </button>
          <button type="button" className={styles.meetingPrimary} disabled={over} onClick={() => onDone(invitees)}>
            Xong
          </button>
        </div>
      }
    >
      <div className={`${styles.dialogBody} ${styles.dialogBodyFill}`}>
        <div className={styles.memberPicker}>
          <div className={styles.meetingPickHead}>
            <div className={styles.pickTabs} role="tablist" aria-label="Cách chọn người tham gia">
              {tabs.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  role="tab"
                  aria-selected={tab === entry.id}
                  className={tab === entry.id ? `${styles.pickTab} ${styles.pickTabOn}` : styles.pickTab}
                  onClick={() => setTab(entry.id)}
                >
                  {entry.label}
                </button>
              ))}
            </div>
            <button type="button" className={styles.linkButton} disabled={picked.length === 0} onClick={() => setPicked([])}>
              Bỏ chọn tất cả
            </button>
          </div>
          {tab === 'person' ? (
            <PeopleTab people={flat} picked={picked} roleOf={roleOf} onChange={setPicked} />
          ) : index ? (
            tab === 'unit' ? (
              <div className={styles.pickerFill}>
                <OrgPeopleTree
                  index={index}
                  selected={picked}
                  fill
                  searchPlaceholder="Tìm phòng ban hoặc người"
                  onChange={setPicked}
                />
              </div>
            ) : (
              <PositionsTab index={index} picked={picked} onChange={setPicked} />
            )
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
      </div>
    </Shell>
  );
}

/** Chip trên form: nhóm hiện "Tên · N người" (bấm để xem/bớt từng người, X bỏ cả nhóm); một người hiện tên + chức danh/phòng ban. */
function ChipView({ chip, roleOf, nameOf, disabled, open, onToggle, onRemove }: {
  readonly chip: SelectionChip;
  readonly roleOf: (id: string) => string;
  readonly nameOf: (id: string) => string;
  readonly disabled?: boolean;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly onRemove: (ids: readonly string[]) => void;
}) {
  if (chip.kind === 'person') {
    const id = chip.ids[0] as string;
    const role = roleOf(id);
    return (
      <li className={styles.meetingChip}>
        <span className={styles.meetingPersonText}>
          <strong>{chip.label}</strong>
          {role ? <small>{role}</small> : null}
        </span>
        <button type="button" className={styles.meetingIconButton} aria-label={`Bỏ ${chip.label}`} title={`Bỏ ${chip.label}`} disabled={disabled} onClick={() => onRemove(chip.ids)}>
          <X aria-hidden="true" size={15} />
        </button>
      </li>
    );
  }
  const kind = chip.kind === 'position' ? 'Chức danh' : chip.kind === 'unit' ? 'Phòng ban' : 'Một phần phòng ban';
  const title = `${chip.label} · ${chip.ids.length} người`;
  return (
    <li className={`${styles.meetingChip} ${styles.meetingChipGroup} ${open ? styles.meetingChipOpen : ''}`}>
      <button type="button" className={styles.meetingChipToggle} aria-expanded={open} aria-label={`${title}: xem từng người`} title={kind} onClick={onToggle}>
        {open ? <ChevronDown aria-hidden="true" size={14} /> : <ChevronRight aria-hidden="true" size={14} />}
        <span className={styles.meetingPersonText}>
          <strong>{title}</strong>
          <small>{kind}</small>
        </span>
      </button>
      <button type="button" className={styles.meetingIconButton} aria-label={`Bỏ cả nhóm ${chip.label}`} title={`Bỏ cả nhóm ${chip.label}`} disabled={disabled} onClick={() => onRemove(chip.ids)}>
        <X aria-hidden="true" size={15} />
      </button>
      {open ? <ChipMembers chip={chip} roleOf={roleOf} nameOf={nameOf} disabled={disabled} onRemove={onRemove} /> : null}
    </li>
  );
}

/** Số thành viên hiện sẵn khi mở chip nhóm; đông hơn thì "Xem thêm" (không kéo dài form). */
const MEMBER_PREVIEW = 12;

function ChipMembers({ chip, roleOf, nameOf, disabled, onRemove }: {
  readonly chip: SelectionChip;
  readonly roleOf: (id: string) => string;
  readonly nameOf: (id: string) => string;
  readonly disabled?: boolean;
  readonly onRemove: (ids: readonly string[]) => void;
}) {
  const [all, setAll] = useState(false);
  const ids = all ? chip.ids : chip.ids.slice(0, MEMBER_PREVIEW);
  return (
    <div className={styles.meetingChipMemberBox}>
      <ul className={styles.meetingChipMembers} aria-label={`Thành viên ${chip.label}`}>
        {ids.map((id) => (
          <li key={id}>
            <span className={styles.meetingPersonText}>
              <strong>{nameOf(id)}</strong>
              {roleOf(id) ? <small>{roleOf(id)}</small> : null}
            </span>
            <button type="button" className={styles.meetingIconButton} aria-label={`Bỏ ${nameOf(id)}`} title={`Bỏ ${nameOf(id)}`} disabled={disabled} onClick={() => onRemove([id])}>
              <X aria-hidden="true" size={14} />
            </button>
          </li>
        ))}
      </ul>
      {chip.ids.length > MEMBER_PREVIEW ? (
        <button type="button" className={`${styles.linkButton} ${styles.meetingAddNote}`} onClick={() => setAll((current) => !current)}>
          {all ? 'Thu gọn' : `Xem thêm ${chip.ids.length - MEMBER_PREVIEW} người`}
        </button>
      ) : null}
    </div>
  );
}

/** Số chip hiện sẵn trên form; nhiều hơn thì "Xem thêm" (form không dài ra khi mời đông). */
const CHIP_PREVIEW = 4;

/**
 * Hàng mời người trong khung "Đường dẫn phòng họp" (theo mẫu): icon nhóm người + "N thành viên" (N = số người sẽ được mời, đã bỏ trùng, bỏ người
 * tạo, bỏ người nghỉ) và nút xanh "Mời" mở bảng chọn hàng loạt. Bên dưới là chip gọn theo phòng ban/chức danh (bấm để xem/bớt từng người), tối đa
 * vài chip rồi "Xem thêm"; bấm "N thành viên" để ẩn/hiện chip.
 */
export function ParticipantsField({ value, disabled, onChange }: { readonly value: readonly string[]; readonly disabled?: boolean; readonly onChange: (ids: string[]) => void }) {
  const { me } = useChat();
  const { byId } = usePeople();
  const myId = me.userId.toLowerCase();
  const omit = useMemo(() => new Set([myId]), [myId]);
  const { index } = useOrganizationIndex(true, omit);
  const roleOf = useRoleOf();
  const [picking, setPicking] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [showChips, setShowChips] = useState(true);
  const [showAll, setShowAll] = useState(false);
  const nameOf = useCallback((id: string) => byId.get(id.toLowerCase())?.fullName ?? index?.byId.get(id)?.name ?? 'Người dùng', [byId, index]);
  const chips = useMemo(() => groupSelection(index, value, nameOf), [index, value, nameOf]);
  const count = value.length;
  const shown = showAll ? chips : chips.slice(0, CHIP_PREVIEW);
  return (
    <div className={styles.meetingInvite}>
      <div className={styles.meetingInviteRow}>
        <button
          type="button"
          className={styles.meetingMembers}
          aria-expanded={count > 0 ? showChips : undefined}
          title={count > 0 ? (showChips ? 'Ẩn danh sách người được mời' : 'Xem người được mời') : 'Mời người tham gia'}
          disabled={disabled}
          onClick={() => (count > 0 ? setShowChips((current) => !current) : setPicking(true))}
        >
          <Users aria-hidden="true" size={22} />
          <span>{count > 0 ? `${count} thành viên` : 'Chưa mời ai'}</span>
        </button>
        <button type="button" className={styles.meetingPrimary} aria-label="Mời người tham gia" title="Mời người tham gia (chọn theo phòng ban, chức danh hoặc từng người)" disabled={disabled} onClick={() => setPicking(true)}>
          <UserPlus aria-hidden="true" size={15} /> Mời
        </button>
      </div>
      {count > 0 && showChips ? (
        <>
          <ul className={styles.meetingPeople} aria-label="Người tham gia">
            {shown.map((chip) => (
              <ChipView
                key={chip.key}
                chip={chip}
                roleOf={roleOf}
                nameOf={nameOf}
                disabled={disabled}
                open={open === chip.key}
                onToggle={() => setOpen((current) => (current === chip.key ? null : chip.key))}
                onRemove={(ids) => onChange(removeAll(value, ids))}
              />
            ))}
          </ul>
          {chips.length > CHIP_PREVIEW ? (
            <button type="button" className={`${styles.linkButton} ${styles.meetingAddNote}`} onClick={() => setShowAll((current) => !current)}>
              {showAll ? 'Thu gọn' : `Xem thêm ${chips.length - CHIP_PREVIEW} nhóm`}
            </button>
          ) : null}
        </>
      ) : null}
      {picking ? (
        <ParticipantPickerDialog
          selected={value}
          onClose={() => setPicking(false)}
          onDone={(ids) => {
            onChange(ids);
            setShowChips(true);
            setPicking(false);
          }}
        />
      ) : null}
    </div>
  );
}
