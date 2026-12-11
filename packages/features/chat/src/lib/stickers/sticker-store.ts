import { isChatStickerId } from '@enterprise-platform/contracts-chat';

/** Nhãn dán dùng gần đây và yêu thích: lưu theo trình duyệt (localStorage), id không còn trong danh sách bị bỏ khi đọc. */

const RECENT_KEY = 'ep-chat-sticker-recent';
const FAVORITE_KEY = 'ep-chat-sticker-favorite';
const TAB_KEY = 'ep-chat-picker-tab';
export const STICKER_RECENT_LIMIT = 24;
export const STICKER_FAVORITE_LIMIT = 60;

function read(key: string): string[] {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(key) ?? '[]') as unknown;
    return Array.isArray(parsed) ? parsed.filter(isChatStickerId) : [];
  } catch {
    return [];
  }
}

function write(key: string, value: unknown): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Không lưu được thì thôi.
  }
}

export const recentStickers = () => read(RECENT_KEY).slice(0, STICKER_RECENT_LIMIT);
export const favoriteStickers = () => read(FAVORITE_KEY).slice(0, STICKER_FAVORITE_LIMIT);

export function rememberSticker(id: string): string[] {
  const next = [id, ...recentStickers().filter((value) => value !== id)].slice(0, STICKER_RECENT_LIMIT);
  write(RECENT_KEY, next);
  return next;
}

/** Bật/tắt yêu thích; trả danh sách mới (nhãn dán mới thích nằm đầu). */
export function toggleFavoriteSticker(id: string): string[] {
  const current = favoriteStickers();
  const next = current.includes(id) ? current.filter((value) => value !== id) : [id, ...current].slice(0, STICKER_FAVORITE_LIMIT);
  write(FAVORITE_KEY, next);
  return next;
}

export type PickerTab = 'sticker' | 'emoji';

export function loadPickerTab(): PickerTab {
  try {
    return window.localStorage.getItem(TAB_KEY) === 'emoji' ? 'emoji' : 'sticker';
  } catch {
    return 'sticker';
  }
}

export function savePickerTab(tab: PickerTab): void {
  try {
    window.localStorage.setItem(TAB_KEY, tab);
  } catch {
    // Không lưu được thì thôi.
  }
}
