export type ReadingPane = 'right' | 'bottom' | 'off';

export interface MailPrefs {
  readingPane: ReadingPane;
  compact: boolean;
  groupByDate: boolean;
  /** Gom các thư cùng chủ đề thành một hội thoại trong danh sách. */
  conversations: boolean;
  sound: boolean;
  /** Mã hộp thư đang xem (hoặc 'all' là Tất cả hộp thư đến). */
  account: string;
  folder: string;
}

export const DEFAULT_PREFS: MailPrefs = { readingPane: 'right', compact: false, groupByDate: true, conversations: false, sound: false, account: '', folder: 'INBOX' };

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
      sound: value.sound === true,
      account: typeof value.account === 'string' ? value.account : '',
      folder: typeof value.folder === 'string' && value.folder ? value.folder : 'INBOX',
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
