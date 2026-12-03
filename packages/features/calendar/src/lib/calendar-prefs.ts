import { CALENDAR_SOURCES, type CalendarSource } from '@enterprise-platform/contracts-calendar';
import type { CalendarViewKind } from './calendar-layout';

/** Lựa chọn xem lịch ghi nhớ ở trình duyệt (chỉ tiện lợi; chặn lưu trữ thì dùng mặc định). */

export type CalendarTab = 'calendar' | 'rooms' | 'fleet';

export interface CalendarPrefs {
  readonly tab: CalendarTab;
  readonly view: CalendarViewKind;
  /** Người đang xem; rỗng = chỉ mình. */
  readonly userIds: readonly string[];
  /** Nguồn đang hiện. */
  readonly sources: readonly CalendarSource[];
  /** Loại lịch đang lọc; rỗng = tất cả. */
  readonly typeIds: readonly string[];
  /** Phòng đang lọc ở tab Phòng họp; rỗng = tất cả. */
  readonly roomIds: readonly string[];
  /** Xe đang lọc ở tab Điều xe; rỗng = tất cả. */
  readonly vehicleIds: readonly string[];
}

export const PREFS_KEY = 'ep.calendar.prefs.v1';
export const DEFAULT_PREFS: CalendarPrefs = { tab: 'calendar', view: 'month', userIds: [], sources: CALENDAR_SOURCES, typeIds: [], roomIds: [], vehicleIds: [] };

const VIEWS: readonly CalendarViewKind[] = ['month', 'week', 'day', 'agenda'];
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : []);

export function parsePrefs(raw: unknown): CalendarPrefs {
  if (!raw || typeof raw !== 'object') return DEFAULT_PREFS;
  const data = raw as Record<string, unknown>;
  const sources = strings(data.sources).filter((entry): entry is CalendarSource => (CALENDAR_SOURCES as readonly string[]).includes(entry));
  return {
    tab: data.tab === 'rooms' ? 'rooms' : data.tab === 'fleet' ? 'fleet' : 'calendar',
    view: VIEWS.includes(data.view as CalendarViewKind) ? (data.view as CalendarViewKind) : DEFAULT_PREFS.view,
    userIds: strings(data.userIds),
    sources: sources.length > 0 ? sources : DEFAULT_PREFS.sources,
    typeIds: strings(data.typeIds),
    roomIds: strings(data.roomIds),
    vehicleIds: strings(data.vehicleIds),
  };
}

export function loadPrefs(): CalendarPrefs {
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    return raw ? parsePrefs(JSON.parse(raw)) : DEFAULT_PREFS;
  } catch {
    return DEFAULT_PREFS;
  }
}

export function savePrefs(prefs: CalendarPrefs): void {
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Trình duyệt chặn lưu trữ: lựa chọn chỉ giữ đến khi tải lại trang.
  }
}
