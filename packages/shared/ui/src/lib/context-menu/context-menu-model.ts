import type { ReactNode } from 'react';

/**
 * Menu chuột phải dùng chung của ERP: kiểu dữ liệu, sổ đăng ký vùng menu theo từng sự kiện `contextmenu`, và các quy tắc
 * thuần (ô nhập liệu giữ menu gốc, Shift + chuột phải là lối thoát về menu trình duyệt, gom và lọc mục).
 *
 * Cách hoạt động: mỗi vùng có menu (dòng bảng, thẻ, tin nhắn, cả màn hình...) gắn `onContextMenu` do `contextMenuHandler`
 * hoặc `useContextMenu` tạo ra. Sự kiện nổi bọt từ trong ra ngoài nên vùng trong cùng đăng ký trước; `ContextMenuRoot`
 * (gắn một lần ở layout gốc của mỗi ứng dụng) nghe ở `window`, gom các vùng theo đúng thứ tự đó, thêm mục tự nhận từ DOM
 * (chữ đang bôi đen, liên kết, ảnh, dòng bảng, nút của màn) và mục chung, rồi mở một menu duy nhất.
 */

export interface ContextMenuItem {
  /** Mã ổn định của mục; mục trùng mã ở vùng ngoài bị bỏ (vùng trong được ưu tiên). */
  readonly id: string;
  readonly label: string;
  readonly icon?: ReactNode;
  /** Phím tắt tương đương để người dùng học dần, ví dụ `Ctrl+K`. Chỉ hiển thị, menu không tự gắn phím. */
  readonly shortcut?: string;
  /** Chữ nhỏ phụ dưới nhãn, ví dụ "đến 14:00". */
  readonly note?: string;
  readonly danger?: boolean;
  /** `true` thì mục mờ và không chạy; chuỗi là lý do, hiện khi rê chuột. */
  readonly disabled?: boolean | string;
  readonly separatorBefore?: boolean;
  /** Có thì mục mở menu con (không chạy `onSelect`). */
  readonly children?: readonly ContextMenuItem[];
  readonly onSelect?: () => unknown;
}

export type ContextMenuEntry = ContextMenuItem | null | undefined | false;

export interface ContextMenuSection {
  readonly id: string;
  /** Tiêu đề nhỏ của nhóm, ví dụ mã phiếu hay tên tài liệu; bỏ trống thì chỉ có đường kẻ ngăn. */
  readonly title?: string;
  readonly items: readonly ContextMenuEntry[];
}

/** Đã lọc mục rỗng, sẵn để vẽ. */
export interface ResolvedSection {
  readonly id: string;
  readonly title?: string;
  readonly items: readonly ContextMenuItem[];
}

export interface ContextMenuRequest {
  /** Phần tử ngay dưới con trỏ (hoặc phần tử đang focus khi mở bằng bàn phím). */
  readonly target: Element;
  /** Chữ đang bôi đen (đã cắt khoảng trắng hai đầu), rỗng nếu không có. */
  readonly selection: string;
}

export type ContextMenuBuildResult = ContextMenuSection | readonly ContextMenuEntry[] | null | undefined;
export type ContextMenuBuilder = (request: ContextMenuRequest) => ContextMenuBuildResult;

export interface ContextMenuRegistration {
  /** Phần tử gắn `onContextMenu` (để biết vùng nằm trong hay ngoài dòng bảng). */
  readonly element: Element | null;
  readonly build: ContextMenuBuilder;
  readonly title?: string;
  readonly id: string;
  /** `target` (mặc định): đối tượng dưới con trỏ; `page`: mục của cả màn (tạo mới, tải lại dữ liệu...), xếp sau. */
  readonly level: 'target' | 'page';
}

export interface ContextMenuSectionOptions {
  readonly title?: string;
  readonly id?: string;
  readonly level?: 'target' | 'page';
}

/** Hàm tiện ích có sẵn khi ứng dụng gắn đủ khung (chat, tìm nhanh...); thiếu thì mục tương ứng tự ẩn. */
export interface ContextMenuCapabilities {
  /** Mở hộp chọn cuộc trò chuyện để gửi một liên kết hay đoạn chữ vào chat. */
  readonly shareToChat: (payload: { readonly title: string; readonly url?: string; readonly text?: string }) => void;
  /** Mở chat 1-1 với một người. */
  readonly messageUser: (userId: string) => void;
  /** Mở khung chat. */
  readonly openChat: () => void;
  /** Mở hộp tìm nhanh của phân hệ (Ctrl+K). */
  readonly quickSearch: () => void;
}

/* ------------------------------ Sổ đăng ký ------------------------------- */

const registry = new WeakMap<Event, ContextMenuRegistration[]>();
let sequence = 0;

interface ReactLikeEvent {
  readonly nativeEvent: Event;
  readonly currentTarget: EventTarget | null;
}

function nativeOf(event: Event | ReactLikeEvent): Event {
  return 'nativeEvent' in event ? event.nativeEvent : event;
}

/**
 * Thêm một vùng menu vào sự kiện `contextmenu` đang nổi bọt. Gọi trong `onContextMenu` của phần tử; vùng gọi trước (trong
 * cùng) đứng trên. Không chặn menu trình duyệt ở đây: `ContextMenuRoot` quyết định (ô nhập liệu, Shift...).
 */
export function addContextMenuSection(
  event: Event | ReactLikeEvent,
  build: ContextMenuBuilder,
  options: ContextMenuSectionOptions = {},
): void {
  const native = nativeOf(event);
  const list = registry.get(native) ?? [];
  const current = event.currentTarget;
  sequence += 1;
  list.push({
    element: current instanceof Element ? current : null,
    build,
    title: options.title,
    id: options.id ?? `section-${sequence}`,
    level: options.level ?? 'target',
  });
  registry.set(native, list);
}

export function registrationsOf(event: Event): readonly ContextMenuRegistration[] {
  return registry.get(event) ?? [];
}

/* ---------------------------- Quy tắc thuần ---------------------------- */

const NON_TEXT_INPUTS = new Set(['button', 'checkbox', 'radio', 'submit', 'reset', 'image', 'range', 'color', 'file', 'hidden']);

/** Ô nhập liệu (input chữ, textarea, ô chọn, vùng soạn thảo): giữ menu gốc của trình duyệt để dán, sửa chính tả. */
export function isEditableTarget(target: Element | null): boolean {
  if (!target) return false;
  const field = target.closest('input, textarea, select, [contenteditable]');
  if (!field) return false;
  if (field instanceof HTMLInputElement) return !NON_TEXT_INPUTS.has(field.type);
  if (field.hasAttribute('contenteditable')) {
    const value = field.getAttribute('contenteditable');
    // Gần nhất là `contenteditable="false"` (khối chèn không sửa được trong trình soạn thảo) thì không coi là ô nhập.
    return value !== 'false';
  }
  return true;
}

/** Vùng tự xử lý chuột phải (khung vẽ, bản đồ...) đánh dấu `data-native-context-menu` để giữ nguyên hành vi. */
export function isOptedOut(target: Element | null): boolean {
  return Boolean(target?.closest('[data-native-context-menu]'));
}

/** Shift + chuột phải: lối thoát về menu trình duyệt. Mở bằng bàn phím (Shift+F10) thì `button` là 0, không tính. */
export function wantsNativeMenu(event: Pick<MouseEvent, 'shiftKey' | 'button'>): boolean {
  return event.shiftKey && event.button === 2;
}

export function normalizeBuild(result: ContextMenuBuildResult, fallbackId: string, fallbackTitle?: string): ResolvedSection | null {
  if (!result) return null;
  const section: ContextMenuSection = Array.isArray(result)
    ? { id: fallbackId, title: fallbackTitle, items: result as readonly ContextMenuEntry[] }
    : (result as ContextMenuSection);
  const items = section.items.filter((item): item is ContextMenuItem => Boolean(item));
  if (items.length === 0) return null;
  return { id: section.id || fallbackId, title: section.title ?? fallbackTitle, items };
}

const fold = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

/** Bỏ mục trùng mã hoặc trùng nhãn (vùng trong thắng), bỏ nhóm rỗng. */
export function dedupeSections(sections: readonly ResolvedSection[]): ResolvedSection[] {
  const ids = new Set<string>();
  const labels = new Set<string>();
  const result: ResolvedSection[] = [];
  for (const section of sections) {
    const items = section.items.filter((item) => {
      const label = fold(item.label);
      if (ids.has(item.id) || (!item.children && labels.has(label))) return false;
      ids.add(item.id);
      if (!item.children) labels.add(label);
      return true;
    });
    if (items.length > 0) result.push({ ...section, items });
  }
  return result;
}

export const foldForSearch = fold;
