'use client';

import { ChevronRight } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { toast } from '../sonner';
import { foldForSearch, type ContextMenuItem, type ResolvedSection } from './context-menu-model';
import styles from './context-menu.module.css';

/** Điểm mở menu, theo toạ độ khung nhìn. */
export interface ContextMenuAnchor {
  readonly x: number;
  readonly y: number;
}

const EDGE = 8;
const SUB_GAP = 4;
/**
 * Trình duyệt có thể tự cuộn phần tử vừa bấm cho vào hẳn khung nhìn ngay sau khi mở; cuộn trong khoảng này không phải ý
 * người dùng nên không đóng menu.
 */
const SCROLL_GRACE_MS = 250;

/** Kẹp hộp `width × height` đặt tại (x, y) vào trong khung nhìn. */
export function clampToViewport(x: number, y: number, width: number, height: number): { left: number; top: number } {
  return {
    left: Math.max(EDGE, Math.min(x, window.innerWidth - width - EDGE)),
    top: Math.max(EDGE, Math.min(y, window.innerHeight - height - EDGE)),
  };
}

/** Mở từ bàn phím (phím Menu, Shift+F10): đặt menu dưới phần đầu phần tử đang focus. */
export function anchorOfElement(element: Element): ContextMenuAnchor {
  const box = element.getBoundingClientRect();
  return { x: box.left + Math.min(48, box.width / 2), y: box.bottom - 6 };
}

function runItem(item: ContextMenuItem): void {
  try {
    const result = item.onSelect?.();
    if (result && typeof (result as Promise<unknown>).then === 'function') {
      (result as Promise<unknown>).catch((cause: unknown) =>
        toast.error(cause instanceof Error && cause.message ? cause.message : 'Không thực hiện được thao tác.'),
      );
    }
  } catch (cause) {
    toast.error(cause instanceof Error && cause.message ? cause.message : 'Không thực hiện được thao tác.');
  }
}

type Row = { readonly kind: 'heading'; readonly key: string; readonly title: string } | { readonly kind: 'separator'; readonly key: string } | { readonly kind: 'item'; readonly key: string; readonly item: ContextMenuItem; readonly index: number };

function layout(sections: readonly ResolvedSection[]): { rows: Row[]; items: ContextMenuItem[] } {
  const rows: Row[] = [];
  const items: ContextMenuItem[] = [];
  sections.forEach((section, sectionIndex) => {
    if (sectionIndex > 0) rows.push({ kind: 'separator', key: `sep-${section.id}-${sectionIndex}` });
    if (section.title) rows.push({ kind: 'heading', key: `head-${section.id}-${sectionIndex}`, title: section.title });
    section.items.forEach((item, itemIndex) => {
      if (item.separatorBefore && itemIndex > 0) rows.push({ kind: 'separator', key: `sep-${section.id}-${item.id}` });
      rows.push({ kind: 'item', key: `${section.id}-${item.id}`, item, index: items.length });
      items.push(item);
    });
  });
  return { rows, items };
}

interface PanelProps {
  readonly sections: readonly ResolvedSection[];
  readonly label: string;
  /** Menu gốc: điểm mở; menu con: hộp của mục cha (để mở sang phải, hết chỗ thì sang trái). */
  readonly anchor: ContextMenuAnchor | { readonly parent: DOMRect; readonly parentPanel: DOMRect };
  readonly onPick: (item: ContextMenuItem) => void;
  /** Chỉ menu con: ← hoặc Esc quay về mục cha. */
  readonly onBack?: () => void;
  readonly onTab: () => void;
}

function Panel({ sections, label, anchor, onPick, onBack, onTab }: PanelProps) {
  const ref = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const { rows, items } = useMemo(() => layout(sections), [sections]);
  const [active, setActive] = useState(0);
  const [openIndex, setOpenIndex] = useState<number | null>(null);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  const typed = useRef({ text: '', at: 0 });

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const box = element.getBoundingClientRect();
    if ('parent' in anchor) {
      let left = anchor.parent.right + SUB_GAP;
      if (left + box.width > window.innerWidth - EDGE) left = anchor.parentPanel.left - box.width - SUB_GAP;
      setPosition(clampToViewport(left, anchor.parent.top - 7, box.width, box.height));
    } else {
      setPosition(clampToViewport(anchor.x, anchor.y, box.width, box.height));
    }
  }, [anchor, sections]);

  useEffect(() => {
    if (position) itemRefs.current[active]?.focus({ preventScroll: true });
  }, [active, position]);

  const move = (from: number, step: number) => setActive((from + step + items.length) % items.length);

  const openSub = (index: number) => {
    setActive(index);
    setOpenIndex(index);
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    // Phím trong menu con do chính menu con xử lý.
    if (!ref.current?.contains(event.target as Node)) return;
    // Mục đang giữ focus (có thể khác `active` nếu focus được đặt từ ngoài), không thì mục đang chọn.
    const focused = itemRefs.current.indexOf(event.target as HTMLButtonElement);
    const current = focused >= 0 ? focused : active;
    const item = items[current];
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        move(current, 1);
        return;
      case 'ArrowUp':
        event.preventDefault();
        move(current, -1);
        return;
      case 'Home':
        event.preventDefault();
        setActive(0);
        return;
      case 'End':
        event.preventDefault();
        setActive(items.length - 1);
        return;
      case 'ArrowRight':
        if (item?.children?.length && !item.disabled) {
          event.preventDefault();
          openSub(current);
        }
        return;
      case 'ArrowLeft':
        if (onBack) {
          event.preventDefault();
          onBack();
        }
        return;
      case 'Escape':
        if (onBack) {
          event.preventDefault();
          event.stopPropagation();
          onBack();
        }
        return;
      case 'Tab':
        event.preventDefault();
        onTab();
        return;
      default:
    }
    // Gõ chữ cái để nhảy tới mục bắt đầu bằng chữ đó (gõ liền nhiều chữ thì ghép lại).
    if (event.key.length === 1 && /\S/.test(event.key) && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const now = Date.now();
      typed.current = { text: (now - typed.current.at < 700 ? typed.current.text : '') + foldForSearch(event.key), at: now };
      const start = typed.current.text.length > 1 ? current : current + 1;
      for (let step = 0; step < items.length; step += 1) {
        const index = (start + step) % items.length;
        if (foldForSearch(items[index].label).startsWith(typed.current.text)) {
          setActive(index);
          break;
        }
      }
    }
  };

  const openItem = openIndex === null ? undefined : items[openIndex];
  const openButton = openIndex === null ? null : itemRefs.current[openIndex];

  return (
    <>
      <div
        ref={ref}
        role="menu"
        aria-label={label}
        aria-orientation="vertical"
        data-submenu={onBack ? 'true' : undefined}
        className={styles.menu}
        style={{ left: position?.left ?? -9999, top: position?.top ?? -9999, visibility: position ? 'visible' : 'hidden' }}
        onKeyDown={onKeyDown}
      >
        <div className={styles.list}>
          {rows.map((row) => {
            if (row.kind === 'separator') return <div key={row.key} role="separator" className={styles.separator} />;
            if (row.kind === 'heading') {
              return (
                <div key={row.key} role="presentation" className={styles.heading} title={row.title}>
                  {row.title}
                </div>
              );
            }
            const { item, index } = row;
            const disabledReason = typeof item.disabled === 'string' ? item.disabled : undefined;
            const hasChildren = Boolean(item.children?.length);
            return (
              <div key={row.key} className={styles.entry}>
                <button
                  ref={(node) => {
                    itemRefs.current[index] = node;
                  }}
                  type="button"
                  role="menuitem"
                  tabIndex={index === active ? 0 : -1}
                  aria-disabled={item.disabled ? true : undefined}
                  aria-haspopup={hasChildren ? 'menu' : undefined}
                  aria-expanded={hasChildren ? openIndex === index : undefined}
                  aria-keyshortcuts={item.shortcut}
                  title={disabledReason}
                  className={[
                    styles.item,
                    item.danger ? styles.itemDanger : '',
                    item.disabled ? styles.itemDisabled : '',
                    openIndex === index ? styles.itemActive : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  onMouseEnter={() => {
                    setActive(index);
                    setOpenIndex(hasChildren && !item.disabled ? index : null);
                  }}
                  onClick={() => {
                    if (item.disabled) return;
                    if (hasChildren) openSub(index);
                    else onPick(item);
                  }}
                >
                  {item.icon ? (
                    <span className={styles.icon} aria-hidden="true">
                      {item.icon}
                    </span>
                  ) : null}
                  <span className={styles.label}>
                    <span className={styles.labelText}>{item.label}</span>
                    {item.note ? <small className={styles.note}>{item.note}</small> : null}
                  </span>
                  {item.shortcut ? <kbd className={styles.shortcut}>{item.shortcut}</kbd> : null}
                  {hasChildren ? <ChevronRight aria-hidden="true" className={styles.chevron} /> : null}
                </button>
              </div>
            );
          })}
        </div>
      </div>
      {openItem?.children && openButton && ref.current ? (
        <Panel
          sections={[{ id: `${openItem.id}-children`, items: openItem.children }]}
          label={openItem.label}
          anchor={{ parent: openButton.getBoundingClientRect(), parentPanel: ref.current.getBoundingClientRect() }}
          onPick={onPick}
          onTab={onTab}
          onBack={() => {
            setOpenIndex(null);
            openButton.focus({ preventScroll: true });
          }}
        />
      ) : null}
    </>
  );
}

export interface ContextMenuPopupProps {
  readonly anchor: ContextMenuAnchor;
  readonly sections: readonly ResolvedSection[];
  /** Tên của menu cho trình đọc màn hình, ví dụ "Thao tác với tin nhắn". */
  readonly label: string;
  readonly onClose: () => void;
}

/**
 * Hộp menu chuột phải dùng chung (vẽ qua portal vào `body`, kẹp trong khung nhìn). Bàn phím: ↑ ↓ Home End chọn mục, gõ
 * chữ cái để nhảy, Enter/Space chạy, → mở menu con, ← hoặc Esc quay lại, Esc ở menu gốc đóng và trả focus, Tab đóng.
 * Bấm ra ngoài, cuộn trang, đổi cỡ cửa sổ hay rời cửa sổ cũng đóng. Mục bị khoá vẫn chọn được bằng phím để đọc lý do.
 */
export function ContextMenuPopup({ anchor, sections, label, onClose }: ContextMenuPopupProps) {
  const layerRef = useRef<HTMLDivElement>(null);
  const opener = useRef<Element | null>(typeof document === 'undefined' ? null : document.activeElement);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const restoreFocus = useCallback(() => {
    const element = opener.current;
    if (element instanceof HTMLElement && element.isConnected && element !== document.body) element.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    const close = () => onCloseRef.current();
    const outside = (event: Event) => {
      if (!layerRef.current?.contains(event.target as Node)) close();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      // Esc trong menu con chỉ đóng menu con (menu con tự xử lý).
      if ((event.target as Element | null)?.closest?.('[data-submenu="true"]')) return;
      event.preventDefault();
      event.stopPropagation();
      restoreFocus();
      close();
    };
    const openedAt = performance.now();
    const onScroll = (event: Event) => {
      if (performance.now() - openedAt < SCROLL_GRACE_MS) return;
      if (!layerRef.current?.contains(event.target as Node)) close();
    };
    document.addEventListener('mousedown', outside, true);
    document.addEventListener('contextmenu', outside, true);
    document.addEventListener('keydown', onKey);
    document.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
    return () => {
      document.removeEventListener('mousedown', outside, true);
      document.removeEventListener('contextmenu', outside, true);
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('blur', close);
    };
  }, [restoreFocus]);

  const pick = useCallback(
    (item: ContextMenuItem) => {
      restoreFocus();
      onCloseRef.current();
      runItem(item);
    },
    [restoreFocus],
  );

  const hasItems = sections.some((section) => section.items.length > 0);
  if (!hasItems || typeof document === 'undefined') return null;

  return createPortal(
    <div
      ref={layerRef}
      data-context-menu="true"
      style={{ display: 'contents' }}
      onContextMenu={(event) => event.preventDefault()}
    >
      <Panel
        sections={sections}
        label={label}
        anchor={anchor}
        onPick={pick}
        onTab={() => onCloseRef.current()}
      />
    </div>,
    document.body,
  );
}
