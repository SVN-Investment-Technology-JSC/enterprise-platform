import {
  absoluteUrl,
  canCopyImage,
  contextMenuCapability,
  copyImage,
  copyText,
  fileNameOf,
  messageUserItem,
  openInNewTab,
  saveFromUrl,
  shareToChatItem,
} from './context-menu-actions';
import { foldForSearch, type ContextMenuItem, type ResolvedSection } from './context-menu-model';

/**
 * Mục tự nhận từ DOM, để MỌI màn đều có menu hữu ích kể cả khi màn chưa khai báo gì: chữ đang bôi đen, liên kết, ảnh/video,
 * người dùng (`data-ctx-user-id`), dòng bảng/thẻ (mượn đúng các nút có sẵn trên dòng), nút thao tác của màn
 * (`data-ctx-page-actions`) và ô tìm kiếm của màn.
 *
 * "Mượn nút": mục menu bấm hộ chính nút đang hiện trên màn, nên chạy đúng hàm của nút, chỉ có khi nút có (đã theo quyền),
 * và thao tác nguy hiểm vẫn qua hộp xác nhận của nút. Nút bị khoá hay đang ẩn thì không mượn.
 */

const ROW_SELECTOR = 'tr, [role="row"], [data-ctx-row], [role="listitem"], li, article';
const CONTROL_SELECTOR = 'button, [role="button"], a[href]';
const MAX_ROW_CONTROLS = 8;
const MAX_PAGE_CONTROLS = 6;
const MAX_LABEL = 48;

export const truncate = (text: string, max = MAX_LABEL) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);
const squash = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, ' ').trim();

function isHidden(element: Element): boolean {
  if (element.closest('[hidden], [aria-hidden="true"], [inert], [data-ctx-skip]')) return true;
  for (let node: Element | null = element; node && node !== document.body; node = node.parentElement) {
    const style = window.getComputedStyle(node);
    if (style.display === 'none' || style.visibility === 'hidden') return true;
  }
  return false;
}

function isDisabled(element: Element): boolean {
  return (element instanceof HTMLButtonElement && element.disabled) || element.getAttribute('aria-disabled') === 'true';
}

export function controlLabel(element: Element): string {
  return squash(element.getAttribute('aria-label') || element.getAttribute('data-ctx-label') || element.getAttribute('title') || element.textContent);
}

const DANGER = /^(xoa|huy|tu choi|go\b|thu hoi|vo hieu|khoa\b|rut lai|bo duyet|loai bo)/;
/** Nhãn mở đầu bằng động từ thao tác thì giữ nguyên; nhãn là dữ liệu (tên, mã bấm được) thì thành "Mở …". */
const ACTION_VERB =
  /^(\+|khong |xem|sua|xoa|duyet|tu choi|huy|gui|tai|in |in$|mo |mo$|them|tao|lap|chep|sao chep|luu|khoa|go|chuyen|tra |nhan|giao|dong|hoan|ghi|danh dau|bat dau|dung|tiep tuc|phan|cap |thu hoi|kich hoat|vo hieu|dat |doi |nhan ban|lich su|chi tiet|bao tri|xac nhan|tu choi|phe duyet|ket thuc|nop|ky |trinh|bo |chon|cai dat|cau hinh|xuat|nhap|dong bo|lam moi|tai lai|ghim|an |hien |sap xep|loc|tim|danh gia|binh luan|tra loi|chia se|nhac|hen|len lich|ap dung|cong|tru|doi chieu|thanh toan|thu |chi |quyet toan|tam ung|bao cao|kiem|dieu chinh)/;

function proxyLabel(element: Element, label: string): string {
  if (element.tagName === 'A' && !ACTION_VERB.test(foldForSearch(label))) return `Mở ${truncate(label, 36)}`;
  if (ACTION_VERB.test(foldForSearch(label))) return truncate(label);
  return `Mở ${truncate(label, 36)}`;
}

/**
 * Biến các nút/liên kết đang hiện trong `container` thành mục menu bấm hộ nút đó. Bỏ nút bị khoá, ẩn, đánh dấu
 * `data-ctx-skip`, nút chỉ mở menu "…" khác, và nút không có nhãn.
 */
export function proxyControls(
  container: Element,
  options: {
    readonly limit: number;
    readonly idPrefix: string;
    readonly exclude?: (element: Element) => boolean;
    /** Bỏ nút mở menu/hộp chọn khác (`aria-haspopup`), dùng cho dòng bảng. */
    readonly skipPopups?: boolean;
    /** Giữ nguyên nhãn nút (vùng chỉ chứa nút thao tác, không đoán "Mở …"). */
    readonly keepLabels?: boolean;
  },
): ContextMenuItem[] {
  const items: ContextMenuItem[] = [];
  const seen = new Set<string>();
  const controls = Array.from(container.querySelectorAll(CONTROL_SELECTOR));
  for (const control of controls) {
    if (items.length >= options.limit) break;
    if (options.exclude?.(control)) continue;
    if (isDisabled(control) || isHidden(control)) continue;
    if (control.closest('[data-context-menu]')) continue;
    // Nút lồng trong nút khác (vd. nút xoá trong thẻ bấm được) thì chỉ mượn nút trong cùng.
    const label = controlLabel(control);
    if (!label || label.length > 80) continue;
    const folded = foldForSearch(label);
    // Nút "…" / "Thêm thao tác" chỉ mở một menu khác: không mượn (dòng có menu riêng thì nên khai báo bằng `contextMenuHandler`).
    if (/^(\.\.\.|…|thao tac|them thao tac|tuy chon|menu)( |$)/.test(folded)) continue;
    if (options.skipPopups && control.hasAttribute('aria-haspopup') && control.getAttribute('aria-haspopup') !== 'false') continue;
    const text = options.keepLabels ? truncate(label) : proxyLabel(control, label);
    if (seen.has(foldForSearch(text))) continue;
    seen.add(foldForSearch(text));
    items.push({
      id: `${options.idPrefix}-${items.length}-${folded.slice(0, 24)}`,
      label: text,
      danger: DANGER.test(folded),
      onSelect: () => (control as HTMLElement).click(),
    });
    if (control instanceof HTMLAnchorElement && isNavigableHref(control.getAttribute('href'))) {
      const href = control.href;
      items.push({ id: `${options.idPrefix}-${items.length}-tab`, label: 'Mở trong tab mới', onSelect: () => openInNewTab(href) });
    }
  }
  return items;
}

function isNavigableHref(href: string | null): href is string {
  if (!href) return false;
  const value = href.trim();
  return value !== '' && value !== '#' && !/^javascript:/i.test(value);
}

/* --------------------------- Các nguồn tự động -------------------------- */

export interface AutoSection extends ResolvedSection {
  /** Phần tử của vùng, để xếp vùng trong trước vùng ngoài. */
  readonly element: Element | null;
  /** `target`: thuộc đối tượng dưới con trỏ; `page`: của cả màn; `global`: chung toàn hệ thống. */
  readonly level: 'target' | 'page' | 'global';
}

/** Ô tìm kiếm của màn (vùng chứa con trỏ), để "Tìm trên màn hình này". */
export function findSearchInput(scope: ParentNode): HTMLInputElement | null {
  const candidates = Array.from(
    scope.querySelectorAll<HTMLInputElement>('input[type="search"], input[placeholder^="Tìm"], input[aria-label^="Tìm"]'),
  );
  return candidates.find((input) => !input.disabled && !input.readOnly && !isHidden(input) && !input.closest('[data-context-menu], [role="listbox"]')) ?? null;
}

/** Gõ hộ một giá trị vào ô nhập do React điều khiển (đặt qua setter gốc rồi bắn sự kiện `input`). */
export function fillInput(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  if (setter) setter.call(input, value);
  else input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.focus();
  input.select();
}

export function scopeOf(element: Element): Element {
  return element.closest('[role="dialog"], [role="alertdialog"], [data-ctx-scope]') ?? document.body;
}

export function selectionSection(target: Element, selection: string): AutoSection | null {
  if (!selection) return null;
  const scope = scopeOf(target);
  const search = findSearchInput(scope);
  const quick = contextMenuCapability('quickSearch');
  const items: (ContextMenuItem | null)[] = [
    { id: 'selection-copy', label: 'Sao chép', shortcut: 'Ctrl+C', onSelect: () => copyText(selection) },
    search
      ? { id: 'selection-find-here', label: 'Tìm trên màn hình này', onSelect: () => fillInput(search, selection) }
      : null,
    quick
      ? {
          id: 'selection-find-erp',
          label: 'Tìm trong ERP',
          shortcut: 'Ctrl+K',
          onSelect: () => {
            quick();
            // Hộp tìm nhanh mở xong thì focus ở ô tìm: gõ hộ chữ đang chọn vào đó.
            window.setTimeout(() => {
              const active = document.activeElement;
              if (active instanceof HTMLInputElement) fillInput(active, selection);
            }, 60);
          },
        }
      : null,
    shareToChatItem({ title: truncate(selection, 60), text: selection }),
  ];
  return { id: 'selection', title: `“${truncate(selection, 32)}”`, items: items.filter(Boolean) as ContextMenuItem[], element: target, level: 'target' };
}

export function linkSection(target: Element): AutoSection | null {
  const anchor = target.closest('a[href]');
  if (!(anchor instanceof HTMLAnchorElement) || !isNavigableHref(anchor.getAttribute('href'))) return null;
  const href = anchor.href;
  const title = controlLabel(anchor) || href;
  const items: (ContextMenuItem | null)[] = [
    { id: 'link-new-tab', label: 'Mở liên kết trong tab mới', onSelect: () => openInNewTab(href) },
    { id: 'link-copy', label: 'Sao chép liên kết', onSelect: () => copyText(absoluteUrl(href), 'Đã sao chép liên kết') },
    shareToChatItem({ title, url: href }),
  ];
  return { id: 'link', title: truncate(title, 40), items: items.filter(Boolean) as ContextMenuItem[], element: anchor, level: 'target' };
}

export function mediaSection(target: Element): AutoSection | null {
  if (target.closest('[data-ctx-user-id]')) return null;
  const image = target.closest('img');
  if (image instanceof HTMLImageElement) {
    const src = image.currentSrc || image.src;
    if (!src) return null;
    const items: (ContextMenuItem | null)[] = [
      { id: 'image-open', label: 'Mở ảnh trong tab mới', onSelect: () => openInNewTab(src) },
      { id: 'image-save', label: 'Lưu ảnh', onSelect: () => saveFromUrl(src, image.getAttribute('data-file-name') || fileNameOf(src)) },
      canCopyImage() ? { id: 'image-copy', label: 'Sao chép ảnh', onSelect: () => copyImage(image) } : null,
      src.startsWith('data:') ? null : { id: 'image-copy-url', label: 'Sao chép địa chỉ ảnh', onSelect: () => copyText(src) },
    ];
    return { id: 'image', title: 'Ảnh', items: items.filter(Boolean) as ContextMenuItem[], element: image, level: 'target' };
  }
  const video = target.closest('video');
  if (video instanceof HTMLVideoElement) {
    const src = video.currentSrc || video.src;
    const items: (ContextMenuItem | null)[] = [
      { id: 'video-toggle', label: video.paused ? 'Phát' : 'Tạm dừng', onSelect: () => (video.paused ? void video.play() : video.pause()) },
      src ? { id: 'video-save', label: 'Lưu video', onSelect: () => saveFromUrl(src, fileNameOf(src)) } : null,
      src && !src.startsWith('blob:') ? { id: 'video-copy-url', label: 'Sao chép địa chỉ video', onSelect: () => copyText(src) } : null,
    ];
    return { id: 'video', title: 'Video', items: items.filter(Boolean) as ContextMenuItem[], element: video, level: 'target' };
  }
  return null;
}

/** Người dùng: phần tử có `data-ctx-user-id` (ảnh đại diện, tên) → nhắn tin, sao chép tên. */
export function userSection(target: Element): AutoSection | null {
  const element = target.closest('[data-ctx-user-id]');
  const userId = element?.getAttribute('data-ctx-user-id');
  if (!element || !userId) return null;
  const name = squash(element.getAttribute('data-ctx-user-name'));
  const items: (ContextMenuItem | null)[] = [
    messageUserItem(userId),
    name ? { id: 'user-copy-name', label: 'Sao chép tên', onSelect: () => copyText(name) } : null,
  ];
  const list = items.filter(Boolean) as ContextMenuItem[];
  return list.length ? { id: 'user', title: name || undefined, items: list, element, level: 'target' } : null;
}

function cellsOf(row: Element): Element[] {
  return Array.from(row.children).filter((cell) => cell.matches('td, th, [role="cell"], [role="gridcell"]'));
}

function cellText(cell: Element): string {
  // Ô chỉ có nút (cột thao tác) hay ô tích chọn thì không tính là dữ liệu.
  const clone = cell.cloneNode(true) as Element;
  clone.querySelectorAll('button, input, [role="button"], svg').forEach((node) => node.remove());
  return squash(clone.textContent);
}

/** Dòng bảng hay thẻ chứa con trỏ. Dòng tiêu đề không tính. */
export function rowOf(target: Element): Element | null {
  const row = target.closest(ROW_SELECTOR);
  if (!row || row.closest('thead, [role="menu"], [role="listbox"], [role="tablist"], nav, [data-context-menu]')) return null;
  if (row.tagName === 'TR') return target.closest('td') ? row : null;
  // `li`, `article`... chỉ tính là một "dòng" khi đủ nhỏ: khối lớn (cả bài viết dài, cả cột) chứa bảng hay quá nhiều nút
  // thì không mượn nút của nó, tránh menu đầy nút không liên quan.
  if (row.querySelector('table, [role="table"], [role="grid"], [role="row"], li, article')) return null;
  if (row.querySelectorAll(CONTROL_SELECTOR).length > MAX_ROW_CONTROLS * 2) return null;
  return row;
}

function isClickableRow(row: Element): boolean {
  if (row.hasAttribute('data-ctx-open')) return true;
  if (row.getAttribute('role') === 'button' || row.getAttribute('tabindex') === '0') return true;
  return window.getComputedStyle(row).cursor === 'pointer';
}

export function rowSection(target: Element, row: Element): AutoSection | null {
  const cells = cellsOf(row);
  const titleAttr = row.getAttribute('data-ctx-title');
  const heading = squash(titleAttr) || cells.map(cellText).find((text) => text.length > 0) || '';
  const items: ContextMenuItem[] = [];
  if (isClickableRow(row)) {
    items.push({ id: 'row-open', label: 'Mở', onSelect: () => (row as HTMLElement).click() });
  }
  items.push(...proxyControls(row, { limit: MAX_ROW_CONTROLS, idPrefix: 'row', skipPopups: true }));
  if (cells.length > 0) {
    const cell = target.closest('td, th, [role="cell"], [role="gridcell"]');
    const value = cell && row.contains(cell) ? cellText(cell) : '';
    if (value) items.push({ id: 'row-copy-cell', label: 'Sao chép ô', separatorBefore: true, onSelect: () => copyText(value) });
    const line = cells.map(cellText).filter(Boolean).join('\t');
    if (line) items.push({ id: 'row-copy-line', label: 'Sao chép dòng', separatorBefore: !value, onSelect: () => copyText(line) });
  } else {
    const text = squash((row as HTMLElement).innerText ?? row.textContent);
    if (text) items.push({ id: 'row-copy-text', label: 'Sao chép nội dung', separatorBefore: true, onSelect: () => copyText(text.slice(0, 4000)) });
  }
  if (items.length === 0) return null;
  return { id: 'row', title: heading ? truncate(heading, 40) : undefined, items, element: row, level: 'target' };
}

/**
 * Nút thao tác của màn đang xem: vùng `data-ctx-page-actions` (đầu trang của khung module) cùng phạm vi với con trỏ.
 * Màn không có vùng đó thì lấy các nút "Thêm / Tạo / Lập…" nằm ngoài dòng bảng. Kèm "Tìm trên màn hình này" nếu có ô tìm.
 */
export function pageSection(target: Element): AutoSection | null {
  const scope = scopeOf(target);
  const sameScope = (element: Element) => scopeOf(element) === scope;
  const containers = Array.from(scope.querySelectorAll('[data-ctx-page-actions]')).filter(sameScope);
  const items: ContextMenuItem[] = [];
  for (const container of containers) {
    items.push(...proxyControls(container, { limit: MAX_PAGE_CONTROLS - items.length, idPrefix: 'page' }));
  }
  // Nút của màn nằm ngoài dòng bảng: tạo mới (khi màn không có vùng nút đầu trang), tải lại dữ liệu, xuất tệp.
  // Lọc theo nhãn trước (rẻ), rồi mới xét vị trí, khoá, ẩn (đắt): trang có hàng trăm nút vẫn mở menu ngay.
  const buttons = Array.from(scope.querySelectorAll('button')).map((button) => ({ button, text: controlLabel(button) }));
  const pick = (pattern: RegExp, limit: number, label?: string) => {
    let count = 0;
    for (const { button, text } of buttons) {
      if (count >= limit) break;
      if (!pattern.test(foldForSearch(text))) continue;
      if (
        !sameScope(button) ||
        button.closest(`${ROW_SELECTOR}, nav, [role="menu"], [data-context-menu], [role="tablist"], [data-ctx-page-actions]`) ||
        isDisabled(button) ||
        isHidden(button)
      ) {
        continue;
      }
      count += 1;
      items.push({ id: `page-loose-${items.length}`, label: label ?? truncate(text.replace(/^\+\s*/, '')), onSelect: () => button.click() });
    }
  };
  if (containers.length === 0) pick(/^\+?\s*(them|tao|lap|soan|dang ky)\b/, 3);
  pick(/^(lam moi|tai lai)\b/, 1, 'Tải lại dữ liệu');
  if (containers.length === 0) pick(/^xuat\b/, 1);
  const search = findSearchInput(scope);
  if (search && !search.contains(target)) {
    items.push({
      id: 'page-find',
      label: 'Tìm trên màn hình này',
      separatorBefore: items.length > 0,
      onSelect: () => {
        search.focus();
        search.select();
      },
    });
  }
  return items.length ? { id: 'page', items, element: scope, level: 'page' } : null;
}

/** Mục chung của mọi trang: quay lại, tải lại, sao chép đường dẫn trang. */
export function baseItems(): ContextMenuItem[] {
  const items: ContextMenuItem[] = [];
  if (window.history.length > 1) items.push({ id: 'base-back', label: 'Quay lại', shortcut: 'Alt+←', onSelect: () => window.history.back() });
  items.push(
    { id: 'base-reload', label: 'Tải lại trang', shortcut: 'F5', onSelect: () => window.location.reload() },
    { id: 'base-copy-url', label: 'Sao chép đường dẫn trang', onSelect: () => copyText(window.location.href, 'Đã sao chép đường dẫn trang') },
  );
  const openChat = contextMenuCapability('openChat');
  if (openChat) items.push({ id: 'base-open-chat', label: 'Mở chat', onSelect: () => openChat() });
  const quick = contextMenuCapability('quickSearch');
  if (quick) items.push({ id: 'base-quick-search', label: 'Tìm nhanh trong ERP', shortcut: 'Ctrl+K', onSelect: () => quick() });
  return items;
}
