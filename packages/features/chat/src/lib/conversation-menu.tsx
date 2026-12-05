'use client';

import { ContextMenuPopup } from '@enterprise-platform/shared-ui/context-menu';
import { useMemo } from 'react';
import type { MenuItemSpec } from './conversation-prefs';

/**
 * Menu chuột phải / nút "…" của một cuộc trò chuyện hay tin nhắn. Vẽ bằng hộp menu dùng chung của ERP (`ContextMenuPopup`):
 * cùng kiểu, cùng phím (↑↓ Home End, → mở menu con, ← hoặc Esc quay lại / đóng), bấm ra ngoài, cuộn hay đổi cỡ cửa sổ thì
 * đóng. Chuột phải khi ứng dụng đã gắn `ContextMenuRoot` thì đi qua menu chung (gom thêm mục của màn); hộp này dùng cho nút
 * "…" và khi chạy không có khung.
 */
export function ConversationMenu({
  x,
  y,
  items,
  label,
  onClose,
}: {
  x: number;
  y: number;
  items: readonly MenuItemSpec[];
  label: string;
  onClose: () => void;
}) {
  const anchor = useMemo(() => ({ x, y }), [x, y]);
  const sections = useMemo(() => [{ id: 'menu', items }], [items]);
  return <ContextMenuPopup anchor={anchor} sections={sections} label={label} onClose={onClose} />;
}
