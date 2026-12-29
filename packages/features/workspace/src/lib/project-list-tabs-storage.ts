import { parseProjectTabConfig, type ProjectTabConfig } from './project-list-tabs';

/**
 * Bản sao trên trình duyệt của tab Danh sách dự án đã tuỳ chỉnh, khoá theo id người dùng. Bản gốc nằm ở server (kho tuỳ
 * chọn riêng của người dùng trong Workspace, `GET/PUT /me/settings/project-tabs`) để theo người dùng sang máy, trình duyệt và
 * app khác; bản ở đây để vẽ ngay khi vào trang, để dùng tiếp khi server chưa có kho này (bản cũ) hay mất mạng, và là nguồn
 * chuyển lên server một lần cho người đã tuỳ chỉnh từ trước. Mọi lần đọc / ghi bọc try/catch (chế độ riêng tư, bộ nhớ đầy,
 * dữ liệu hỏng).
 */
const VERSION = 1;

export const projectTabsStorageKey = (userId: string | undefined) =>
  `workspace:project-list-tabs:v${VERSION}:${userId ?? 'anonymous'}`;

/** Dấu "bản trên máy này chưa lên được server" (lưu lúc mất mạng / server lỗi): lần vào trang sau đẩy lại bản này lên. */
export const projectTabsPendingKey = (userId: string | undefined) =>
  `workspace:project-list-tabs:pending:v${VERSION}:${userId ?? 'anonymous'}`;

/** Cấu hình đã lưu của người dùng; chưa có hay hỏng thì `undefined` (dùng bộ tab mặc định). */
export function readProjectTabConfig(userId: string | undefined): ProjectTabConfig | undefined {
  try {
    const raw = window.localStorage.getItem(projectTabsStorageKey(userId));
    return raw === null ? undefined : parseProjectTabConfig(JSON.parse(raw));
  } catch {
    return undefined;
  }
}

/** Lưu cấu hình; `false` khi không ghi được (khi đó thay đổi chỉ sống trong phiên trang này). */
export function writeProjectTabConfig(userId: string | undefined, config: ProjectTabConfig): boolean {
  try {
    window.localStorage.setItem(projectTabsStorageKey(userId), JSON.stringify(config));
    return true;
  } catch {
    return false;
  }
}

export function clearProjectTabConfig(userId: string | undefined): void {
  try {
    window.localStorage.removeItem(projectTabsStorageKey(userId));
    window.localStorage.removeItem(projectTabsPendingKey(userId));
  } catch {
    // bỏ qua.
  }
}

/** Bản trên máy còn chờ lên server không. */
export function projectTabConfigPending(userId: string | undefined): boolean {
  try {
    return window.localStorage.getItem(projectTabsPendingKey(userId)) === '1';
  } catch {
    return false;
  }
}

export function setProjectTabConfigPending(userId: string | undefined, pending: boolean): void {
  try {
    if (pending) window.localStorage.setItem(projectTabsPendingKey(userId), '1');
    else window.localStorage.removeItem(projectTabsPendingKey(userId));
  } catch {
    // bỏ qua: không ghi được dấu thì lần sau chỉ không tự đẩy lại.
  }
}
