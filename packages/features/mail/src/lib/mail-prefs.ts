import { FOLDER_WIDTH, LIST_WIDTH, PAGE_SIZES } from './mail-model';

export type QuickId = 'delete' | 'archive' | 'flag' | 'seen' | 'pin';
export const QUICK_IDS: readonly { id: QuickId; label: string }[] = [
  { id: 'delete', label: 'Xoá' },
  { id: 'archive', label: 'Lưu trữ' },
  { id: 'flag', label: 'Gắn cờ' },
  { id: 'seen', label: 'Đã đọc / chưa đọc' },
  { id: 'pin', label: 'Ghim' },
];
export const MAX_QUICK = 4;

/** Một bước của "Bước nhanh". Chuyển/lưu trữ/xoá luôn chạy sau cùng vì thư rời khỏi thư mục hiện tại. */
export type QuickAction =
  | { kind: 'move'; path: string }
  | { kind: 'archive' }
  | { kind: 'delete' }
  | { kind: 'category'; id: number }
  | { kind: 'flag' }
  | { kind: 'seen' }
  | { kind: 'forward'; to: string };

export interface QuickStep {
  id: string;
  name: string;
  actions: QuickAction[];
}

export const MAX_QUICK_STEPS = 8;

/** Sắp bước chạy: đánh dấu/danh mục trước, chuyển tiếp rồi mới tới chuyển/lưu trữ/xoá (thư rời đi). */
export function orderQuickActions(actions: readonly QuickAction[]): QuickAction[] {
  const rank = (action: QuickAction): number => (action.kind === 'flag' || action.kind === 'seen' || action.kind === 'category' ? 0 : action.kind === 'forward' ? 1 : 2);
  return [...actions].sort((a, b) => rank(a) - rank(b));
}

function cleanQuickSteps(value: unknown): QuickStep[] {
  if (!Array.isArray(value)) return [];
  const out: QuickStep[] = [];
  for (const raw of value.slice(0, MAX_QUICK_STEPS)) {
    const item = raw as Partial<QuickStep> | null;
    if (!item || typeof item.id !== 'string' || typeof item.name !== 'string' || !Array.isArray(item.actions)) continue;
    const actions = item.actions.filter((action): action is QuickAction => {
      const a = action as { kind?: string; path?: unknown; id?: unknown; to?: unknown } | null;
      if (!a) return false;
      if (a.kind === 'move') return typeof a.path === 'string' && a.path !== '';
      if (a.kind === 'category') return typeof a.id === 'number' && a.id >= 1 && a.id <= 6;
      if (a.kind === 'forward') return typeof a.to === 'string' && a.to !== '';
      return a.kind === 'archive' || a.kind === 'delete' || a.kind === 'flag' || a.kind === 'seen';
    });
    if (item.name.trim() && actions.length) out.push({ id: item.id, name: item.name.trim().slice(0, 40), actions: actions.slice(0, 6) });
  }
  return out;
}

export type ReadingPane = 'right' | 'bottom' | 'off';

export interface MailPrefs {
  readingPane: ReadingPane;
  compact: boolean;
  groupByDate: boolean;
  /** Gom các thư cùng chủ đề thành một hội thoại trong danh sách. */
  conversations: boolean;
  /** Hiện vài dòng đầu nội dung dưới chủ đề (tải thêm một chút dữ liệu). */
  preview: boolean;
  /** Hộp thư đến chia hai tab Ưu tiên / Khác (Ưu tiên: người mình từng gửi thư tới, thư gắn cờ/ghim/có danh mục hoặc đã trả lời). */
  focused: boolean;
  sound: boolean;
  /** Mã hộp thư đang xem (hoặc 'all' là Tất cả hộp thư đến). */
  account: string;
  folder: string;
  /** Số thư mỗi trang (25, 50 hoặc 100). */
  pageSize: number;
  /** Độ rộng cột thư mục và cột danh sách (px), kéo thanh chia để đổi. */
  folderWidth: number;
  listWidth: number;
  /** Hành động nhanh hiện trên dòng thư khi rê chuột (tối đa 4). */
  quick: QuickId[];
  quickSteps: QuickStep[];
  /** Gợi ý "Chuyển các thư tương tự vào thư mục này?" sau khi chuyển tay hai thư cùng người gửi vào cùng một thư mục. */
  suggestRule: boolean;
}

export const DEFAULT_PREFS: MailPrefs = { readingPane: 'right', compact: false, groupByDate: true, conversations: false, preview: false, focused: false, sound: false, account: '', folder: 'INBOX', pageSize: 50, folderWidth: FOLDER_WIDTH.default, listWidth: LIST_WIDTH.default, quick: ['delete', 'archive', 'flag', 'seen'], quickSteps: [], suggestRule: true };

const KEY = 'ep-mail-prefs';

/** Cài đặt giao diện lưu riêng từng trình duyệt; đọc/ghi hỏng thì dùng mặc định. */
export function loadPrefs(): MailPrefs {
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(KEY);
    if (!raw) return DEFAULT_PREFS;
    const value = JSON.parse(raw) as Partial<MailPrefs>;
    return {
      readingPane: value.readingPane === 'bottom' || value.readingPane === 'off' ? value.readingPane : 'right',
      compact: value.compact === true,
      groupByDate: value.groupByDate !== false,
      conversations: value.conversations === true,
      preview: value.preview === true,
      focused: value.focused === true,
      sound: value.sound === true,
      account: typeof value.account === 'string' ? value.account : '',
      folder: typeof value.folder === 'string' && value.folder ? value.folder : 'INBOX',
      pageSize: PAGE_SIZES.some((size) => size === value.pageSize) ? (value.pageSize as number) : 50,
      folderWidth: typeof value.folderWidth === 'number' ? value.folderWidth : FOLDER_WIDTH.default,
      listWidth: typeof value.listWidth === 'number' ? value.listWidth : LIST_WIDTH.default,
      quick: Array.isArray(value.quick) ? (value.quick.filter((id): id is QuickId => QUICK_IDS.some((item) => item.id === id)).slice(0, MAX_QUICK) as QuickId[]) : DEFAULT_PREFS.quick,
      quickSteps: cleanQuickSteps(value.quickSteps),
      suggestRule: value.suggestRule !== false,
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

export function savePrefs(prefs: MailPrefs): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs));
  } catch {
    /* không lưu được thì lần sau dùng mặc định */
  }
}
