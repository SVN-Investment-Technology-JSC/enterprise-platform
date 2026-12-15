'use client';

import type { CalendarPerson, CalendarSettings, CalendarSource } from '@enterprise-platform/contracts-calendar';
import { SearchableSelect } from '@enterprise-platform/shared-ui';
import { DatePickerInput, MonthPickerInput } from '@enterprise-platform/shared-ui/date-picker';
import { ChevronLeft, ChevronRight, ClipboardClock, Plus, Settings } from 'lucide-react';
import type { CalendarViewKind } from './calendar-layout';
import { dayTitle, monthTitle, parseYmd, startOfWeek, addDays, formatDateOf, toYmd } from './date-utils';
import { PeopleFilter } from './people-filter';
import { TypeFilter } from './type-filter';
import styles from './calendar-shell.module.css';
import ui from './calendar-ui.module.css';

const VIEW_OPTIONS = [
  { value: 'month', label: 'Xem theo tháng' },
  { value: 'week', label: 'Xem theo tuần' },
  { value: 'day', label: 'Xem theo ngày' },
  { value: 'agenda', label: 'Xem theo danh sách' },
];

export function periodTitle(view: CalendarViewKind, anchor: Date): string {
  if (view === 'month' || view === 'agenda') return monthTitle(anchor);
  if (view === 'day') return dayTitle(anchor);
  const start = startOfWeek(anchor);
  return `${formatDateOf(start)} - ${formatDateOf(addDays(start, 6))}`;
}

/** Thanh công cụ của tab Lịch: Hôm nay, ‹ ›, chọn kỳ, bộ lọc người/loại, kiểu xem, cài đặt, tạo lịch. */
export function CalendarToolbar({
  view,
  anchor,
  people,
  selfUserId,
  selectedUserIds,
  settings,
  sources,
  typeIds,
  canManage,
  canCreate = true,
  pendingToggle,
  onViewChange,
  onToday,
  onStep,
  onJump,
  onUsersChange,
  onSourcesChange,
  onTypeIdsChange,
  onOpenSettings,
  onCreate,
}: {
  readonly view: CalendarViewKind;
  readonly anchor: Date;
  readonly people: readonly CalendarPerson[];
  readonly selfUserId: string;
  readonly selectedUserIds: readonly string[];
  readonly settings: CalendarSettings | null;
  readonly sources: readonly CalendarSource[];
  readonly typeIds: readonly string[];
  readonly canManage: boolean;
  /** Ẩn nút "Tạo lịch" khi người xem không có quyền tạo (mặc định hiện, như bản cũ). */
  readonly canCreate?: boolean;
  /** Công tắc "Hiện cột Chờ duyệt"; không truyền (hoặc `null`) thì không hiện công tắc. */
  readonly pendingToggle?: { readonly on: boolean; readonly count: number; readonly onToggle: () => void } | null;
  readonly onViewChange: (view: CalendarViewKind) => void;
  readonly onToday: () => void;
  readonly onStep: (direction: -1 | 1) => void;
  readonly onJump: (date: Date) => void;
  readonly onUsersChange: (ids: string[]) => void;
  readonly onSourcesChange: (next: CalendarSource[]) => void;
  readonly onTypeIdsChange: (next: string[]) => void;
  readonly onOpenSettings: () => void;
  readonly onCreate: () => void;
}) {
  const monthLike = view === 'month' || view === 'agenda';
  return (
    <div className={styles.toolbar}>
      <div className={styles.toolbarGroup}>
        <button type="button" className={ui.btnGhost} onClick={onToday}>
          Hôm nay
        </button>
        <button type="button" className={ui.btnIcon} aria-label="Kỳ trước" onClick={() => onStep(-1)}>
          <ChevronLeft size={18} aria-hidden />
        </button>
        <button type="button" className={ui.btnIcon} aria-label="Kỳ sau" onClick={() => onStep(1)}>
          <ChevronRight size={18} aria-hidden />
        </button>
        <h2 className={styles.period} aria-live="polite">
          {periodTitle(view, anchor)}
        </h2>
        <div className={styles.jump}>
          {monthLike ? (
            <MonthPickerInput
              aria-label="Chọn tháng"
              height={36}
              allowClear={false}
              value={toYmd(anchor).slice(0, 7)}
              onChange={(value) => {
                const date = parseYmd(`${value}-01`);
                if (date) onJump(date);
              }}
            />
          ) : (
            <DatePickerInput
              aria-label="Chọn ngày"
              height={36}
              allowClear={false}
              value={toYmd(anchor)}
              onChange={(value) => {
                const date = parseYmd(value);
                if (date) onJump(date);
              }}
            />
          )}
        </div>
      </div>
      <div className={styles.toolbarGroup}>
        <PeopleFilter people={people} selfUserId={selfUserId} selected={selectedUserIds} onChange={onUsersChange} />
        <TypeFilter settings={settings} sources={sources} typeIds={typeIds} onSourcesChange={onSourcesChange} onTypeIdsChange={onTypeIdsChange} />
        <div className={styles.viewSelect}>
          <SearchableSelect
            options={VIEW_OPTIONS}
            value={view}
            height={36}
            searchInDropdown
            hideDropdownSearch
            dropdownMinWidth={180}
            onChange={(value) => value && onViewChange(value as CalendarViewKind)}
          />
        </div>
        {pendingToggle ? (
          <button
            type="button"
            className={`${ui.filterBtn} ${pendingToggle.on ? ui.filterBtnOn : ''}`}
            aria-pressed={pendingToggle.on}
            title="Hiện cột Chờ duyệt"
            onClick={pendingToggle.onToggle}
          >
            <ClipboardClock size={15} aria-hidden /> Chờ duyệt ({pendingToggle.count})
          </button>
        ) : null}
        {canManage ? (
          <button type="button" className={ui.btnGhost} onClick={onOpenSettings}>
            <Settings size={16} aria-hidden /> Cài đặt
          </button>
        ) : null}
        {canCreate ? (
          <button type="button" className={ui.btnPrimary} onClick={onCreate}>
            <Plus size={16} aria-hidden /> Tạo lịch
          </button>
        ) : null}
      </div>
    </div>
  );
}
