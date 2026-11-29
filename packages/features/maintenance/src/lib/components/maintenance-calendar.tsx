'use client';

import type { MaintenanceOccurrence, MaintenanceSchedule } from '@enterprise-platform/contracts-maintenance';
import { formatDate } from '@enterprise-platform/shared-ui';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import {
  buildCalendarEntries,
  dayKey,
  groupByDay,
  monthGrid,
  parseDayKey,
  weekDays,
  worstTone,
  type CalendarEntry,
  type CalendarTone,
} from '../calendar-model';
import { LINE_HEIGHT, entryHeight, estimateLines, fitCount } from '../calendar-fit';
import type { FrequencyInfo } from '../schedule-rules';
import { Button } from '../ui/button';
import { FormDialog } from '../ui/form-dialog';
import { useMediaQuery } from '../ui/use-media-query';
import { cn } from '../utils';

/**
 * Lịch bảo trì dùng chung (Tổng quan và Lịch bảo trì): lưới tháng hoặc tuần, tuần bắt đầu từ thứ Hai.
 *
 * Một ngày có thể có rất nhiều máy (ví dụ 6 máy cùng đến hạn): ô tháng hiện tối đa 3 mục rồi "+N khác" (đủ 4 mục thì hiện
 * hết, không bao giờ "+1 khác"), góc ô luôn có số việc của ngày; bấm ô mở hộp liệt kê ĐỦ mọi máy của ngày đó (có cuộn),
 * nên không tràn ô và không máy nào bị giấu. Xem tuần hiện đủ mọi máy, không cuộn trong ô. Màn hẹp: ô tháng chỉ hiện số
 * việc, tuần xếp thành danh sách từng ngày. Chú giải màu bấm được để ẩn/hiện từng nhóm trạng thái. Cỡ `compact` chỉ hiện
 * số việc theo màu mức khẩn cấp (cho khối nhỏ trên Tổng quan); bấm ngày để xem đủ.
 *
 * `fill` (từ cỡ md trở lên): lịch lấp đầy chiều cao khung chứa nên KHÔNG cuộn dọc ở mọi cỡ màn hình. Lưới tháng chia đều
 * chiều cao cho 5 hoặc 6 hàng, ô ghi số ngày, số việc và số theo từng mức (như `summary`); ô còn trống thì hiện thêm tối
 * đa 2 tên máy, phần còn lại là "+N khác". Xem tuần: 7 cột lấp đầy khung, mỗi máy một dòng gọn, chứa được bao nhiêu thì
 * hiện bấy nhiêu, dư là "+N khác". Số tên vừa được tính bằng cách đo khung (ResizeObserver) và ước lượng số dòng của từng
 * tên (`calendar-fit.ts`), không cắt chữ, không tràn ô; muốn xem đủ thì bấm ngày mở hộp liệt kê (chỗ duy nhất được cuộn).
 */

export interface MaintenanceCalendarProps {
  readonly schedules: readonly MaintenanceSchedule[];
  readonly occurrences: readonly MaintenanceOccurrence[];
  readonly frequency: (code: string) => FrequencyInfo;
  readonly assetNames?: ReadonlyMap<string, string>;
  /** `summary`: lịch lấp đầy chiều cao khung, mỗi ô ghi to số việc của ngày và số theo từng mức (cho Tổng quan). */
  readonly variant?: 'full' | 'compact' | 'summary';
  /** Lấp đầy chiều cao khung chứa (khung chứa phải có chiều cao cố định, là flex dọc); chỉ có tác dụng từ cỡ md trở lên. */
  readonly fill?: boolean;
  /** Mở phiếu hoặc lịch từ hộp chi tiết của ngày. */
  readonly onOpenEntry?: (entry: CalendarEntry) => void;
  /** Mục nào có nút mở trong hộp ngày; bỏ trống thì mục nào cũng có (khi đã truyền `onOpenEntry`). */
  readonly canOpenEntry?: (entry: CalendarEntry) => boolean;
}

const TONE_LABEL: Readonly<Record<CalendarTone, string>> = { overdue: 'Quá hạn', open: 'Đang mở', upcoming: 'Sắp đến hạn', done: 'Đã xong' };
const TONE_CHIP: Readonly<Record<CalendarTone, string>> = {
  overdue: 'bg-red-50 text-red-800 ring-red-200',
  open: 'bg-amber-50 text-amber-900 ring-amber-200',
  upcoming: 'bg-blue-50 text-blue-800 ring-blue-200',
  done: 'bg-emerald-50 text-emerald-800 ring-emerald-200',
};
const TONE_DOT: Readonly<Record<CalendarTone, string>> = { overdue: 'bg-red-500', open: 'bg-amber-500', upcoming: 'bg-blue-500', done: 'bg-emerald-500' };
const TONE_COUNT: Readonly<Record<CalendarTone, string>> = { overdue: 'bg-red-600 text-white', open: 'bg-amber-500 text-white', upcoming: 'bg-blue-600 text-white', done: 'bg-emerald-600 text-white' };
const WEEKDAY_SHORT = ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'] as const;
const WEEKDAY_LONG = ['Chủ nhật', 'Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy'] as const;
const MAX_CHIPS = 3;
/** Dưới chiều cao hàng này (px) ô tháng thu đệm lại cho đủ chỗ hai dòng (ngày + số theo mức). */
const TIGHT_ROW_HEIGHT = 60;
/** Dưới chiều cao hàng này (px) thu nhỏ thêm chữ và đệm của ô một dòng. */
const MICRO_ROW_HEIGHT = 40;

const TONES = ['overdue', 'open', 'upcoming', 'done'] as const;

function Chip({ entry, titleOnly }: { entry: CalendarEntry; titleOnly?: boolean }) {
  return (
    <span className={cn('block w-full break-words rounded px-1.5 py-0.5 text-left text-xs font-medium leading-4 ring-1 ring-inset', TONE_CHIP[entry.tone])}>
      {entry.title}
      {entry.sub && !titleOnly ? <span className="font-normal opacity-80"> · {entry.sub}</span> : null}
    </span>
  );
}

interface GridSize {
  readonly width: number;
  readonly height: number;
  /** Chiều cao hàng tiêu đề thứ trong tuần. */
  readonly head: number;
}

/** Đo lưới lịch (bề rộng, chiều cao, hàng tiêu đề) mỗi khi khung đổi cỡ; chỉ đo khi `active`. */
function useGridSize(ref: RefObject<HTMLElement | null>, active: boolean): GridSize {
  const [size, setSize] = useState<GridSize>({ width: 0, height: 0, head: 0 });
  useLayoutEffect(() => {
    const element = ref.current;
    if (!active || !element) return undefined;
    const read = () => {
      const next = { width: element.clientWidth, height: element.clientHeight, head: (element.firstElementChild as HTMLElement | null)?.offsetHeight ?? 0 };
      setSize((previous) => (previous.width === next.width && previous.height === next.height && previous.head === next.head ? previous : next));
    };
    read();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(read);
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, active]);
  return size;
}

function DayDialog({
  dayKeyValue,
  entries,
  today,
  onClose,
  onOpenEntry,
  canOpenEntry,
}: {
  dayKeyValue: string;
  entries: readonly CalendarEntry[];
  today: string;
  onClose: () => void;
  onOpenEntry?: (entry: CalendarEntry) => void;
  canOpenEntry?: (entry: CalendarEntry) => boolean;
}) {
  const date = parseDayKey(dayKeyValue);
  const counts = TONES.map((tone) => ({ tone, count: entries.filter((entry) => entry.tone === tone).length })).filter((entry) => entry.count > 0);
  const subtitle = entries.length === 0 ? 'Không có việc nào' : `${entries.length} việc`;
  return (
    <FormDialog open onClose={onClose} title={`${WEEKDAY_LONG[date.getDay()]}, ${formatDate(date)}${dayKeyValue === today ? ' (hôm nay)' : ''}`} subtitle={subtitle} size="lg">
      {counts.length > 0 ? (
        <p className="m-0 flex flex-wrap gap-2 text-xs">
          {counts.map((entry) => (
            <span key={entry.tone} className={cn('inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-medium ring-1 ring-inset', TONE_CHIP[entry.tone])}>
              {entry.count} {TONE_LABEL[entry.tone].toLowerCase()}
            </span>
          ))}
        </p>
      ) : null}
      {entries.length === 0 ? (
        <p className="m-0 py-6 text-center text-sm text-slate-500">Ngày này không có phiếu hay lịch đến hạn.</p>
      ) : (
        <ul className="m-0 flex max-h-[min(34rem,65vh)] list-none flex-col divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200 p-0" aria-label="Các máy của ngày này">
          {entries.map((entry) => {
            const canOpen = onOpenEntry && (canOpenEntry ? canOpenEntry(entry) : true);
            return (
              <li key={entry.id} className="flex items-start gap-3 px-3 py-2.5">
                <span className={cn('mt-1.5 size-2.5 flex-none rounded-full', TONE_DOT[entry.tone])} aria-hidden="true" />
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="break-words text-sm font-semibold text-slate-800">{entry.title}</span>
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className={cn('rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset', TONE_CHIP[entry.tone])}>{TONE_LABEL[entry.tone]}</span>
                    <span className="break-words text-xs text-slate-500">
                      {[entry.assetCode !== entry.title ? entry.assetCode : '', entry.sub, entry.assignee ? `Giao cho ${entry.assignee}` : 'Chưa giao người'].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                </div>
                {canOpen ? (
                  <Button type="button" variant="outline" size="sm" className="flex-none rounded-md" onClick={() => { onClose(); onOpenEntry(entry); }}>
                    {entry.occurrenceId ? 'Mở phiếu' : 'Mở lịch'}
                  </Button>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </FormDialog>
  );
}

export function MaintenanceCalendar({ schedules, occurrences, frequency, assetNames, variant = 'full', fill = false, onOpenEntry, canOpenEntry }: MaintenanceCalendarProps) {
  const summary = variant === 'summary';
  const compact = variant === 'compact' || summary;
  const wide = useMediaQuery('(min-width: 768px)');
  // `filling`: lưới lấp đầy khung chứa (không cuộn dọc); `fitNames`: ô còn chỗ thì hiện thêm tên máy.
  const filling = summary || (fill && !compact && wide);
  const fitNames = filling && !summary;
  const [cursor, setCursor] = useState(() => new Date());
  const [view, setView] = useState<'month' | 'week'>('month');
  const [openDay, setOpenDay] = useState<string>();
  const [hiddenTones, setHiddenTones] = useState<ReadonlySet<CalendarTone>>(new Set());
  const today = dayKey(new Date());
  const weekView = view === 'week' && !compact;
  const rowCount = Math.ceil(monthGrid(cursor).length / 7);
  const trackRows = weekView ? 1 : rowCount;
  const gridRef = useRef<HTMLDivElement>(null);
  const size = useGridSize(gridRef, filling);
  const cellWidth = size.width > 0 ? (size.width - 6) / 7 : 0;
  const rowHeight = size.height > 0 ? (size.height - size.head - trackRows) / trackRows : 0;
  // Hàng thấp (màn nhỏ, 6 hàng): thu đệm; thấp hơn nữa thì gộp số ngày, số theo mức và số việc vào MỘT dòng cho vừa ô.
  const pad = rowHeight > 0 && rowHeight < TIGHT_ROW_HEIGHT ? 4 : summary ? 8 : 6;
  const gapPx = pad === 4 ? 2 : 4;
  const micro = rowHeight > 0 && rowHeight < MICRO_ROW_HEIGHT;

  const days = useMemo(() => (weekView ? weekDays(cursor) : monthGrid(cursor)), [cursor, weekView]);
  const entries = useMemo(
    () => buildCalendarEntries({ schedules, occurrences, frequency, assetNames, from: dayKey(days[0]), to: dayKey(days[days.length - 1]) }),
    [schedules, occurrences, frequency, assetNames, days],
  );
  const toneCounts = useMemo(() => {
    const result: Record<CalendarTone, number> = { overdue: 0, open: 0, upcoming: 0, done: 0 };
    for (const entry of entries) result[entry.tone] += 1;
    return result;
  }, [entries]);
  const byDay = useMemo(() => groupByDay(entries.filter((entry) => !hiddenTones.has(entry.tone))), [entries, hiddenTones]);
  const toggleTone = (tone: CalendarTone) =>
    setHiddenTones((current) => {
      const next = new Set(current);
      if (next.has(tone)) next.delete(tone);
      else next.add(tone);
      return next;
    });

  const move = (direction: -1 | 1) =>
    setCursor((current) => (weekView ? new Date(current.getFullYear(), current.getMonth(), current.getDate() + direction * 7) : new Date(current.getFullYear(), current.getMonth() + direction, 1)));
  const title = weekView ? `${formatDate(days[0])} – ${formatDate(days[6])}` : `Tháng ${cursor.getMonth() + 1}/${cursor.getFullYear()}`;
  const total = days.reduce((sum, date) => sum + (weekView || date.getMonth() === cursor.getMonth() ? (byDay.get(dayKey(date))?.length ?? 0) : 0), 0);

  return (
    <div className={cn('flex flex-col gap-3', summary && 'h-full min-h-0', filling && !summary && 'min-h-0 flex-1')}>
      <div className="flex flex-none flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <div className="flex flex-wrap items-center gap-1">
          <Button type="button" variant="outline" size="icon" className="rounded-md" aria-label={weekView ? 'Tuần trước' : 'Tháng trước'} onClick={() => move(-1)}>
            <ChevronLeft />
          </Button>
          <Button type="button" variant="outline" size="icon" className="rounded-md" aria-label={weekView ? 'Tuần sau' : 'Tháng sau'} onClick={() => move(1)}>
            <ChevronRight />
          </Button>
          <Button type="button" variant="outline" size="sm" className="rounded-md" onClick={() => setCursor(new Date())}>
            Hôm nay
          </Button>
          <strong className="ml-2 text-sm text-slate-800" aria-live="polite">{title}</strong>
          {compact && !summary ? null : <span className={cn('text-xs text-slate-500', fitNames && 'hidden 2xl:inline')}>{total} việc trong {weekView ? 'tuần' : 'tháng'}</span>}
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          {compact ? (
            <ul className="m-0 flex list-none flex-wrap gap-x-3 gap-y-1 p-0 text-xs text-slate-600" aria-label="Chú giải màu">
              {TONES.map((tone) => (
                <li key={tone} className="inline-flex items-center gap-1.5">
                  <span className={cn('size-2.5 rounded-full', TONE_DOT[tone])} aria-hidden="true" />
                  {TONE_LABEL[tone]}
                </li>
              ))}
            </ul>
          ) : (
            <div role="group" aria-label="Lọc theo trạng thái" className="flex flex-wrap gap-1.5">
              {TONES.map((tone) => {
                const shown = !hiddenTones.has(tone);
                return (
                  <button
                    key={tone}
                    type="button"
                    aria-pressed={shown}
                    title={shown ? `Bấm để ẩn việc ${TONE_LABEL[tone].toLowerCase()}` : `Bấm để hiện việc ${TONE_LABEL[tone].toLowerCase()}`}
                    className={cn(
                      'inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border px-2.5 text-xs transition-colors',
                      shown ? 'border-slate-200 bg-white font-medium text-slate-700 hover:bg-slate-50' : 'border-dashed border-slate-300 bg-slate-50 text-slate-400 line-through',
                    )}
                    onClick={() => toggleTone(tone)}
                  >
                    <span className={cn('size-2.5 rounded-full', shown ? TONE_DOT[tone] : 'bg-slate-300')} aria-hidden="true" />
                    {TONE_LABEL[tone]}
                    <span className="tabular-nums text-slate-500">{toneCounts[tone]}</span>
                  </button>
                );
              })}
            </div>
          )}
          {compact ? null : (
            <div role="group" aria-label="Kiểu xem lịch" className="inline-flex rounded-lg bg-slate-100 p-1">
              {([['month', 'Tháng'], ['week', 'Tuần']] as const).map(([id, label]) => (
                <button key={id} type="button" aria-pressed={view === id} className={cn('cursor-pointer rounded-md border-0 px-3 py-1 text-[0.8125rem] font-semibold', view === id ? 'bg-white text-slate-900 shadow-sm' : 'bg-transparent text-slate-600 hover:text-slate-900')} onClick={() => setView(id)}>
                  {label}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      <div
        ref={gridRef}
        className={cn(
          'grid gap-px overflow-hidden rounded-lg border border-slate-200 bg-slate-200',
          filling && weekView ? 'grid-cols-7' : weekView ? 'grid-cols-1 md:grid-cols-7' : 'grid-cols-7',
          filling && 'min-h-0 flex-1',
        )}
        style={filling ? { gridTemplateRows: `auto repeat(${trackRows}, minmax(0px, 1fr))` } : undefined}
        role="grid"
        aria-label={title}
      >
        {WEEKDAY_SHORT.map((label) => (
          <div key={label} role="columnheader" className={cn('bg-slate-50 px-1 py-1.5 text-center text-xs font-semibold uppercase tracking-wide text-slate-600', weekView && 'hidden md:block')}>
            {label}
          </div>
        ))}
        {days.map((date) => {
          const key = dayKey(date);
          const items = byDay.get(key) ?? [];
          const outside = !weekView && date.getMonth() !== cursor.getMonth();
          const isToday = key === today;
          const worst = worstTone(items);
          const label = `${WEEKDAY_LONG[date.getDay()]} ${formatDate(date)}: ${items.length} việc`;
          const dayHead = (
            <span className="flex w-full flex-none items-center justify-between gap-1">
              <span className={cn('inline-flex size-6 items-center justify-center rounded-full text-xs font-semibold tabular-nums', isToday ? 'bg-blue-600 text-white' : outside ? 'text-slate-400' : 'text-slate-700')}>{date.getDate()}</span>
              {items.length > 0 && worst ? (
                <span className={cn('flex items-baseline gap-1 tabular-nums', outside && 'opacity-50')}>
                  <span className={cn('rounded-md px-1.5 text-base font-bold leading-6', TONE_COUNT[worst])}>{items.length}</span>
                  {cellWidth === 0 || cellWidth >= 112 ? <span className="text-xs text-slate-500">việc</span> : null}
                </span>
              ) : null}
            </span>
          );

          if (filling && weekView) {
            // Xem tuần lấp đầy khung: mỗi máy một dòng gọn, hiện bấy nhiêu máy cột chứa được, phần dư là "+N khác".
            const available = rowHeight - 12 - 24 - 4 - 2;
            const heights = items.map((entry) => entryHeight(estimateLines(entry.sub ? `${entry.title} · ${entry.sub}` : entry.title, cellWidth - 24)));
            const count = fitCount({ heights, available });
            const hiddenCount = items.length - count;
            return (
              <button
                key={key}
                type="button"
                role="gridcell"
                aria-label={label}
                className={cn(
                  'flex min-h-0 min-w-0 cursor-pointer flex-col items-stretch gap-1 overflow-hidden border-0 bg-white p-1.5 text-left transition-colors hover:bg-blue-50/60 focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-blue-600',
                  isToday && 'bg-blue-50',
                )}
                onClick={() => setOpenDay(key)}
              >
                {dayHead}
                <span className="flex w-full min-w-0 flex-col gap-1">
                  {items.slice(0, count).map((entry) => (
                    <Chip key={entry.id} entry={entry} />
                  ))}
                  {hiddenCount > 0 ? <span className="rounded px-1.5 py-0.5 text-xs font-semibold leading-4 text-blue-700">+{hiddenCount} khác</span> : null}
                </span>
              </button>
            );
          }

          const flatMonth = filling && !weekView;
          const perTone = flatMonth ? TONES.map((tone) => ({ tone, count: items.filter((entry) => entry.tone === tone).length })).filter((entry) => entry.count > 0) : [];
          const toneLines = perTone.length > 0 ? Math.max(1, Math.ceil((perTone.length * 34) / Math.max(1, cellWidth - 2 * pad))) : 0;
          const oneLine = flatMonth && rowHeight > 0 && rowHeight < 2 * pad + 24 + (toneLines > 0 ? gapPx + toneLines * LINE_HEIGHT : 0);

          const slim = micro || cellWidth < 96;
          if (oneLine) {
            const badgeWidth = (slim ? 17 : 22) + (items.length > 9 ? 8 : 0);
            const tonesWidth = perTone.reduce((sum, entry) => sum + 9 + String(entry.count).length * 7, 0) + Math.max(0, perTone.length - 1) * 6;
            const showTones = tonesWidth <= cellWidth - (slim ? 8 : 12) - (slim ? 20 : 24) - badgeWidth - 12;
            return (
              <button
                key={key}
                type="button"
                role="gridcell"
                aria-label={label}
                className={cn(
                  'flex min-h-0 min-w-0 cursor-pointer flex-row items-center overflow-hidden border-0 bg-white text-left transition-colors hover:bg-blue-50/60 focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-blue-600',
                  slim ? 'gap-0.5 px-1 py-px' : pad === 4 ? 'gap-1.5 p-1' : 'gap-1.5 p-1.5',
                  outside && 'bg-slate-50',
                  isToday && 'bg-blue-50',
                )}
                onClick={() => setOpenDay(key)}
              >
                <span className={cn('inline-flex flex-none items-center justify-center rounded-full text-xs font-semibold tabular-nums', slim ? 'size-5' : 'size-6', isToday ? 'bg-blue-600 text-white' : outside ? 'text-slate-400' : 'text-slate-700')}>{date.getDate()}</span>
                {showTones ? (
                  <span className={cn('flex min-w-0 flex-1 items-center justify-center gap-x-1.5 whitespace-nowrap text-xs leading-4 tabular-nums text-slate-600', outside && 'opacity-50')}>
                    {perTone.map((entry) => (
                      <span key={entry.tone} className="inline-flex items-center gap-0.5" title={`${entry.count} ${TONE_LABEL[entry.tone].toLowerCase()}`}>
                        <span className={cn('size-1.5 rounded-full', TONE_DOT[entry.tone])} aria-hidden="true" />
                        {entry.count}
                      </span>
                    ))}
                  </span>
                ) : (
                  <span className="flex-1" />
                )}
                {items.length > 0 && worst ? <span className={cn('flex-none rounded-md font-bold tabular-nums', slim ? 'px-1' : 'px-1.5', slim ? 'text-sm leading-5' : 'text-base leading-6', TONE_COUNT[worst], outside && 'opacity-50')} title={`${items.length} việc`}>{items.length}</span> : null}
              </button>
            );
          }

          if (filling) {
            // Ô tháng lấp đầy: số ngày, số việc to, số theo từng mức; còn chỗ thì thêm tối đa 2 tên máy.
            let names: CalendarEntry[] = [];
            let hiddenCount = 0;
            if (fitNames && items.length > 0) {
              const available = rowHeight - 2 * pad - 24 - gapPx - (toneLines > 0 ? toneLines * LINE_HEIGHT + gapPx : 0) - 2;
              const heights = items.map((entry) => entryHeight(estimateLines(entry.title, cellWidth - 2 * pad - 12)));
              const count = fitCount({ heights, available, max: 2 });
              names = items.slice(0, count);
              hiddenCount = count > 0 ? items.length - count : 0;
            }
            return (
              <button
                key={key}
                type="button"
                role="gridcell"
                aria-label={label}
                className={cn(
                  'flex min-h-0 min-w-0 cursor-pointer flex-col overflow-hidden border-0 bg-white text-left transition-colors hover:bg-blue-50/60 focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-blue-600',
                  pad === 4 ? 'gap-0.5 p-1' : pad === 8 ? 'gap-1 p-2' : 'gap-1 p-1.5',
                  summary ? 'justify-between' : 'items-stretch',
                  outside && 'bg-slate-50',
                  isToday && 'bg-blue-50',
                )}
                onClick={() => setOpenDay(key)}
              >
                {dayHead}
                {perTone.length > 0 ? (
                  <span className={cn('flex flex-none flex-wrap gap-x-2 gap-y-0.5 text-xs leading-4 tabular-nums text-slate-600', outside && 'opacity-50')}>
                    {perTone.map((entry) => (
                      <span key={entry.tone} className="inline-flex items-center gap-1" title={`${entry.count} ${TONE_LABEL[entry.tone].toLowerCase()}`}>
                        <span className={cn('size-2 rounded-full', TONE_DOT[entry.tone])} aria-hidden="true" />
                        {entry.count}
                      </span>
                    ))}
                  </span>
                ) : null}
                {names.length > 0 ? (
                  <span className={cn('flex w-full min-w-0 flex-col gap-1', outside && 'opacity-60')}>
                    {names.map((entry) => (
                      <Chip key={entry.id} entry={entry} titleOnly />
                    ))}
                    {hiddenCount > 0 ? <span className="rounded px-1.5 py-0.5 text-xs font-semibold leading-4 text-blue-700">+{hiddenCount} khác</span> : null}
                  </span>
                ) : null}
              </button>
            );
          }

          const shown = weekView || items.length <= MAX_CHIPS + 1 ? items : items.slice(0, MAX_CHIPS);
          const hiddenCount = items.length - shown.length;
          return (
            <button
              key={key}
              type="button"
              role="gridcell"
              aria-label={label}
              className={cn(
                'flex min-w-0 cursor-pointer flex-col gap-1 border-0 bg-white p-1.5 text-left transition-colors hover:bg-blue-50/60 focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-blue-600',
                compact ? 'min-h-[3.25rem] items-center justify-center' : weekView ? 'min-h-[5rem] md:min-h-[14rem]' : 'min-h-[3.5rem] md:min-h-[7.5rem]',
                outside && 'bg-slate-50 text-slate-400',
                isToday && 'bg-blue-50',
              )}
              onClick={() => setOpenDay(key)}
            >
              <span className={cn('flex w-full items-center gap-1 text-xs font-semibold tabular-nums', compact ? 'flex-col justify-center' : weekView ? 'justify-between' : 'flex-col justify-center md:flex-row md:justify-between', outside ? 'text-slate-400' : 'text-slate-700')}>
                <span className="inline-flex items-center gap-1.5">
                  <span className={cn('inline-flex size-6 items-center justify-center rounded-full', isToday && 'bg-blue-600 text-white')}>{date.getDate()}</span>
                  {weekView ? <span className="font-medium text-slate-500 md:hidden">{WEEKDAY_LONG[date.getDay()]}</span> : null}
                </span>
                {items.length > 0 && worst ? <span className={cn('min-w-5 rounded-full px-1.5 text-center text-[0.6875rem] font-bold leading-5', TONE_COUNT[worst])}>{items.length}</span> : null}
              </span>
              {compact ? null : (
                <span className={cn('w-full flex-col gap-1', weekView ? 'flex' : 'hidden md:flex')}>
                  {shown.map((entry) => (
                    <Chip key={entry.id} entry={entry} />
                  ))}
                  {hiddenCount > 0 ? <span className="rounded px-1.5 py-0.5 text-xs font-semibold text-blue-700">+{hiddenCount} khác</span> : null}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {openDay ? <DayDialog dayKeyValue={openDay} entries={byDay.get(openDay) ?? []} today={today} onClose={() => setOpenDay(undefined)} onOpenEntry={onOpenEntry} canOpenEntry={canOpenEntry} /> : null}
    </div>
  );
}
