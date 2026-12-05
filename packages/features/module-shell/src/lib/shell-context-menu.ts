'use client';

import { registerContextMenuCapability, useGlobalContextMenu, type ContextMenuItem } from '@enterprise-platform/shared-ui/context-menu';
import { useEffect } from 'react';
import type { ModuleNavItem } from './module-shell.types';

/** Số trang tối đa trong menu con "Đi tới" (thanh bên dài thì vẫn còn ô tìm nhanh). */
const MAX_NAV_ITEMS = 24;

/**
 * Mục chung khung module góp vào menu chuột phải ở mọi trang của phân hệ: "Đi tới" các trang trên thanh bên và
 * "Tìm nhanh trong ERP" (Ctrl+K) khi phân hệ có hộp tìm nhanh. Nút thao tác đầu trang (`actions`) thì vùng đầu trang
 * đánh dấu `data-ctx-page-actions` để menu mượn lại.
 */
export function useShellContextMenu<TViewId extends string>(options: {
  readonly nav: readonly ModuleNavItem<TViewId>[];
  readonly view: TViewId;
  readonly onViewChange: (next: TViewId) => void;
  readonly onQuickSearch?: () => void;
}): void {
  const { onQuickSearch } = options;
  useEffect(() => (onQuickSearch ? registerContextMenuCapability('quickSearch', onQuickSearch) : undefined), [onQuickSearch]);

  useGlobalContextMenu(() => {
    const pages = options.nav.filter((item) => !item.hidden && item.id !== options.view).slice(0, MAX_NAV_ITEMS);
    if (pages.length === 0) return null;
    const children: ContextMenuItem[] = pages.map((item) => ({
      id: `nav-${item.id}`,
      label: item.parent ? `${item.parent} › ${item.label}` : item.label,
      onSelect: () => options.onViewChange(item.id),
    }));
    return [{ id: 'shell-go-to', label: 'Đi tới', children }];
  });
}
