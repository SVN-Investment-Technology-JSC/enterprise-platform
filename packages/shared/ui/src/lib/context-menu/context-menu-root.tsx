'use client';

import {
  createElement,
  useCallback,
  useEffect,
  useRef,
  useSyncExternalStore,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react';
import {
  baseItems,
  linkSection,
  mediaSection,
  pageSection,
  rowOf,
  rowSection,
  selectionSection,
  userSection,
  type AutoSection,
} from './context-menu-dom';
import {
  addContextMenuSection,
  dedupeSections,
  isEditableTarget,
  isOptedOut,
  normalizeBuild,
  registrationsOf,
  wantsNativeMenu,
  type ContextMenuBuilder,
  type ContextMenuBuildResult,
  type ContextMenuItem,
  type ContextMenuRequest,
  type ContextMenuSection,
  type ContextMenuSectionOptions,
  type ResolvedSection,
} from './context-menu-model';
import { anchorOfElement, ContextMenuPopup, type ContextMenuAnchor } from './context-menu-popup';

const MENU_LABEL = 'Menu thao tác';
/** Khi đã có mục của đối tượng dưới con trỏ, mục chung gom vào một menu con cho menu gọn. */
const GLOBAL_GROUP_LABEL = 'Thao tác chung';

/* ------------------------------- Trạng thái ------------------------------ */

interface OpenState {
  readonly key: number;
  readonly anchor: ContextMenuAnchor;
  readonly sections: readonly ResolvedSection[];
  readonly label: string;
}

let state: OpenState | null = null;
let openCount = 0;
let activeRoots = 0;
const listeners = new Set<() => void>();

function setState(next: OpenState | null) {
  state = next;
  listeners.forEach((listener) => listener());
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** Ứng dụng đã gắn `ContextMenuRoot` chưa: thành phần cũ dùng để chọn góp vào menu chung hay tự mở hộp menu của mình. */
export function isContextMenuRootActive(): boolean {
  return activeRoots > 0;
}

export function closeContextMenu(): void {
  if (state) setState(null);
}

/**
 * Mở menu dùng chung bằng tay (ví dụ nút "…" của một dòng) tại một điểm hoặc dưới một phần tử. Trả `false` khi ứng dụng
 * chưa gắn `ContextMenuRoot` (nơi gọi tự dựng `ContextMenuPopup` nếu cần chạy cả khi không có khung).
 */
export function openContextMenu(
  at: ContextMenuAnchor | Element,
  content: ContextMenuBuildResult | readonly ContextMenuSection[],
  label = MENU_LABEL,
): boolean {
  if (activeRoots === 0) return false;
  const list: readonly ContextMenuSection[] =
    Array.isArray(content) && content.length > 0 && content.every((entry) => entry && typeof entry === 'object' && 'items' in entry)
      ? (content as readonly ContextMenuSection[])
      : ([content] as unknown as ContextMenuSection[]);
  const sections = dedupeSections(
    list.map((section, index) => normalizeBuild(section as ContextMenuBuildResult, `manual-${index}`)).filter((section): section is ResolvedSection => Boolean(section)),
  );
  if (sections.length === 0) return false;
  openCount += 1;
  setState({ key: openCount, anchor: at instanceof Element ? anchorOfElement(at) : at, sections, label });
  return true;
}

/* ----------------------------- Mục toàn cục ------------------------------ */

const globalBuilders = new Set<{ current: ContextMenuBuilder }>();

/**
 * Mục chung do khung ứng dụng góp (tìm nhanh, trợ lý, đi tới trang...), có ở mọi menu. Chỉ dùng ở khung (module shell,
 * chat), không dùng ở từng màn: màn dùng `useContextMenu(..., { level: 'page' })`.
 */
export function useGlobalContextMenu(build: ContextMenuBuilder): void {
  const ref = useRef(build);
  ref.current = build;
  useEffect(() => {
    const entry = { current: (request: ContextMenuRequest) => ref.current(request) };
    globalBuilders.add(entry);
    return () => {
      globalBuilders.delete(entry);
    };
  }, []);
}

/* ------------------------------ Gom menu -------------------------------- */

function depthOf(element: Element | null): number {
  let depth = 0;
  for (let node = element; node; node = node.parentElement) depth += 1;
  return depth;
}

function safeBuild(build: ContextMenuBuilder, request: ContextMenuRequest): ContextMenuBuildResult {
  try {
    return build(request);
  } catch {
    return null;
  }
}

function selectedText(target: Element): string {
  const selection = typeof window.getSelection === 'function' ? window.getSelection() : null;
  const text = selection?.toString().trim() ?? '';
  if (!text || !selection || selection.rangeCount === 0) return '';
  // Chỉ tính khi bấm vào (hoặc gần) chính đoạn đang bôi đen, không phải chữ chọn sót ở chỗ khác.
  const range = selection.getRangeAt(0);
  const container = range.commonAncestorContainer;
  const host = container instanceof Element ? container : container.parentElement;
  if (!host) return '';
  return host.contains(target) || target.contains(host) || (typeof range.intersectsNode === 'function' && range.intersectsNode(target)) ? text : '';
}

export interface ResolvedContextMenu {
  readonly anchor: ContextMenuAnchor;
  readonly sections: readonly ResolvedSection[];
}

/**
 * Quyết định menu cho một sự kiện `contextmenu`: `null` nghĩa là để trình duyệt hiện menu gốc (ô nhập liệu, Shift + chuột
 * phải, vùng `data-native-context-menu`, hay một thành phần cũ đã tự xử lý bằng `preventDefault`).
 */
export function resolveContextMenu(event: MouseEvent): ResolvedContextMenu | null {
  const raw = event.target;
  const target = raw instanceof Element ? raw : raw instanceof Node ? raw.parentElement : null;
  if (!target) return null;
  if (target.closest('[data-context-menu]')) return null;
  if (wantsNativeMenu(event) || isEditableTarget(target) || isOptedOut(target)) return null;
  const registrations = registrationsOf(event);
  if (event.defaultPrevented && registrations.length === 0) return null;

  const selection = selectedText(target);
  const request: ContextMenuRequest = { target, selection };

  const targeted: AutoSection[] = [];
  const pageLevel: AutoSection[] = [];
  const push = (section: AutoSection | null) => {
    if (!section) return;
    (section.level === 'target' ? targeted : pageLevel).push(section);
  };

  push(mediaSection(target));
  push(linkSection(target));
  push(userSection(target));
  // Vùng do màn khai báo; bỏ vùng không chứa con trỏ trong DOM (React nổi bọt qua portal: menu của màn phía sau không
  // được lọt vào hộp thoại đang mở).
  for (const registration of registrations) {
    if (registration.element && !registration.element.contains(target)) continue;
    const section = normalizeBuild(safeBuild(registration.build, request), registration.id, registration.title);
    if (section) push({ ...section, element: registration.element, level: registration.level });
  }
  const row = rowOf(target);
  if (row && !registrations.some((registration) => registration.element && (registration.element === row || row.contains(registration.element)))) {
    push(rowSection(target, row));
  }
  push(pageSection(target));

  const byDepth = (left: AutoSection, right: AutoSection) => depthOf(right.element) - depthOf(left.element);
  const ordered: ResolvedSection[] = [];
  const selectionPart = selectionSection(target, selection);
  if (selectionPart) ordered.push(selectionPart);
  ordered.push(...[...targeted].sort(byDepth), ...[...pageLevel].sort(byDepth));

  const globalItems: ContextMenuItem[] = [];
  for (const builder of globalBuilders) {
    const section = normalizeBuild(safeBuild(builder.current, request), 'global');
    if (section) globalItems.push(...section.items);
  }
  globalItems.push(...baseItems());
  const hasTarget = Boolean(selectionPart) || targeted.length > 0;
  const globalSection: ResolvedSection = hasTarget
    ? { id: 'global', items: [{ id: 'global-group', label: GLOBAL_GROUP_LABEL, children: dedupeSections([{ id: 'g', items: globalItems }])[0]?.items ?? [] }] }
    : { id: 'global', items: globalItems };
  ordered.push(globalSection);

  const sections = dedupeSections(ordered);
  if (sections.length === 0) return null;
  const keyboard = event.clientX === 0 && event.clientY === 0;
  return { anchor: keyboard ? anchorOfElement(target) : { x: event.clientX, y: event.clientY }, sections };
}

/**
 * Gắn MỘT lần ở layout gốc của mỗi ứng dụng web (cạnh `TitleTooltips`): nghe chuột phải (và phím Menu, Shift+F10) trên cả
 * trang, mở menu ERP đúng chỗ con trỏ. Ô nhập liệu và Shift + chuột phải giữ menu gốc của trình duyệt.
 */
export function ContextMenuRoot() {
  const current = useSyncExternalStore(subscribe, () => state, () => null);
  const ownerRef = useRef(false);

  useEffect(() => {
    // Chỉ một gốc hoạt động dù lỡ gắn hai lần (tránh hai menu chồng nhau).
    if (activeRoots > 0) return undefined;
    activeRoots += 1;
    ownerRef.current = true;
    const onContextMenu = (event: MouseEvent) => {
      const resolved = resolveContextMenu(event);
      if (!resolved) return;
      event.preventDefault();
      openCount += 1;
      setState({ key: openCount, anchor: resolved.anchor, sections: resolved.sections, label: MENU_LABEL });
    };
    window.addEventListener('contextmenu', onContextMenu);
    return () => {
      window.removeEventListener('contextmenu', onContextMenu);
      activeRoots -= 1;
      ownerRef.current = false;
      setState(null);
    };
  }, []);

  if (!current || !ownerRef.current) return null;
  return <ContextMenuPopup key={current.key} anchor={current.anchor} sections={current.sections} label={current.label} onClose={closeContextMenu} />;
}

/* --------------------------------- API ---------------------------------- */

type MenuEvent = ReactMouseEvent<Element> | MouseEvent;

/**
 * `onContextMenu` cho một vùng (dòng trong danh sách, thẻ...), dùng được trong vòng lặp. `build` chạy lúc mở menu nên
 * đọc được trạng thái mới nhất và không tốn gì khi render.
 */
export function contextMenuHandler(build: ContextMenuBuilder, options?: ContextMenuSectionOptions): (event: MenuEvent) => void {
  return (event) => addContextMenuSection(event as never, build, options);
}

/** Như `contextMenuHandler` nhưng ổn định giữa các lần render (dùng cho vùng lớn: cả màn, khung chi tiết). */
export function useContextMenu(build: ContextMenuBuilder, options?: ContextMenuSectionOptions): (event: MenuEvent) => void {
  const ref = useRef(build);
  ref.current = build;
  const title = options?.title;
  const level = options?.level;
  const id = options?.id;
  return useCallback(
    (event: MenuEvent) => addContextMenuSection(event as never, (request) => ref.current(request), { title, level, id }),
    [title, level, id],
  );
}

/** Gộp `onContextMenu` sẵn có của phần tử với vùng menu mới. */
export function chainContextMenu<E extends MenuEvent>(
  first: ((event: E) => void) | undefined,
  second: (event: E) => void,
): (event: E) => void {
  return (event) => {
    first?.(event);
    second(event);
  };
}

export interface ContextMenuAreaProps {
  readonly build: ContextMenuBuilder;
  readonly title?: string;
  readonly level?: 'target' | 'page';
  readonly className?: string;
  readonly style?: CSSProperties;
  readonly as?: 'div' | 'span' | 'section';
  readonly children?: ReactNode;
}

/**
 * Bọc ngoài một khối có sẵn để thêm vùng menu mà không sửa sâu vào bên trong (khung soạn tin, khung cuộc gọi...).
 * Không truyền `className` thì khung bọc dùng `display: contents`, không ảnh hưởng bố cục.
 */
export function ContextMenuArea({ build, title, level, className, style, as = 'div', children }: ContextMenuAreaProps) {
  const onContextMenu = useContextMenu(build, { title, level });
  return createElement(as, { className, style: className || style ? style : { display: 'contents' }, onContextMenu }, children);
}
