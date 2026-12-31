'use client';

import { useCallback, useState, type MouseEvent as ReactMouseEvent, type ReactNode, type SyntheticEvent } from 'react';
import { addContextMenuSection, normalizeBuild, type ContextMenuBuildResult, type ResolvedSection } from './context-menu-model';
import { anchorOfElement, ContextMenuPopup, type ContextMenuAnchor } from './context-menu-popup';
import { isContextMenuRootActive } from './context-menu-root';

const stop = (event: SyntheticEvent) => event.stopPropagation();

/**
 * Góp một vùng vào menu chuột phải: ứng dụng đã gắn `ContextMenuRoot` thì góp vào menu chung (cùng mục ảnh, sao chép...); chưa gắn (cổng khách) thì tự
 * mở hộp menu chung tại con trỏ. Chữ đang bôi đen thì để trình duyệt hiện menu sao chép của nó. `element` phải được vẽ ở nơi dùng; cú bấm trong hộp
 * menu không nổi bọt lên cây React của nơi dùng (lớp phủ xem ảnh đóng khi bấm nền).
 */
export function useContextMenuSection(label: string): {
  readonly onContextMenu: (event: ReactMouseEvent<Element>, build: () => ContextMenuBuildResult) => void;
  readonly element: ReactNode;
} {
  const [open, setOpen] = useState<{ readonly anchor: ContextMenuAnchor; readonly sections: readonly ResolvedSection[] } | null>(null);
  const onContextMenu = useCallback((event: ReactMouseEvent<Element>, build: () => ContextMenuBuildResult) => {
    if (isContextMenuRootActive()) {
      addContextMenuSection(event, () => build());
      return;
    }
    if (event.defaultPrevented || event.shiftKey) return;
    if (typeof window !== 'undefined' && window.getSelection?.()?.toString().trim()) return;
    const section = normalizeBuild(build(), 'local');
    if (!section) return;
    event.preventDefault();
    event.stopPropagation();
    const keyboard = event.clientX === 0 && event.clientY === 0;
    const anchor = keyboard && event.currentTarget instanceof Element ? anchorOfElement(event.currentTarget) : { x: event.clientX, y: event.clientY };
    setOpen({ anchor, sections: [section] });
  }, []);
  const close = useCallback(() => setOpen(null), []);
  const element = open ? (
    <span style={{ display: 'contents' }} onClick={stop} onMouseDown={stop} onPointerDown={stop} onContextMenu={stop}>
      <ContextMenuPopup anchor={open.anchor} sections={open.sections} label={label} onClose={close} />
    </span>
  ) : null;
  return { onContextMenu, element };
}
