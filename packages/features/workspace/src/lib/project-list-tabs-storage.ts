import { parseProjectTabConfig, type ProjectTabConfig } from './project-list-tabs';

/**
 * Nơi lưu tab Danh sách dự án đã tuỳ chỉnh của từng người dùng: localStorage của trình duyệt, khoá theo id người dùng (cùng
 * cách lưu thứ tự cột, kiểu xuống dòng của bảng). Hệ thống chưa có kho tuỳ chọn người dùng phía server cho Workspace, nên
 * tuỳ chỉnh chỉ theo máy và trình duyệt đang dùng. Mọi lần đọc / ghi bọc try/catch (chế độ riêng tư, bộ nhớ đầy, dữ liệu hỏng).
 */
const VERSION = 1;

export const projectTabsStorageKey = (userId: string | undefined) =>
  `workspace:project-list-tabs:v${VERSION}:${userId ?? 'anonymous'}`;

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
  } catch {
    // bỏ qua.
  }
}
