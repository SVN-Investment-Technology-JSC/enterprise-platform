'use client';

import { ContextMenuPopup, type ContextMenuItem } from '@enterprise-platform/shared-ui/context-menu';
import { Check } from 'lucide-react';
import { useMemo, useRef, type KeyboardEvent, type MouseEvent } from 'react';
import type { MenuActionId, MenuEntry, MenuItem } from '../context-menu.model';

/** Điểm mở menu, theo toạ độ khung nhìn. */
export interface MenuAnchor {
  readonly x: number;
  readonly y: number;
}

export const anchorFromMouse = (event: MouseEvent): MenuAnchor => ({ x: event.clientX, y: event.clientY });

/** Phím bàn phím tương đương chuột phải: phím Menu, hoặc Shift + F10. */
export const isMenuKey = (event: KeyboardEvent): boolean =>
  event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10');

/** Mở menu từ bàn phím: dưới phần đầu dòng đang focus. */
export function anchorFromElement(element: Element): MenuAnchor {
  const box = element.getBoundingClientRect();
  return { x: box.left + Math.min(48, box.width / 2), y: box.bottom - 6 };
}

const isItem = <TAction extends string>(entry: MenuEntry<TAction>): entry is MenuItem<TAction> => entry.kind === 'item';

export interface ContextMenuProps<TAction extends string = MenuActionId> {
  readonly anchor: MenuAnchor;
  readonly entries: readonly MenuEntry<TAction>[];
  readonly label: string;
  readonly onClose: () => void;
  readonly onPick: (id: TAction) => void;
}

/** Dấu tick của mục bật tắt; mục đang tắt giữ chỗ cùng cỡ để nhãn không xê dịch khi bật. */
function checkMark(checked: boolean | undefined) {
  if (checked === undefined) return undefined;
  return checked ? <Check size={14} /> : <span style={{ display: 'inline-block', width: 14, height: 14 }} />;
}

/** Đổi danh sách mục (có đường kẻ) sang mục của menu chung; đường kẻ thành `separatorBefore` của mục kế tiếp. */
export function toContextMenuItems<TAction extends string>(
  entries: readonly MenuEntry<TAction>[],
  onPick: (id: TAction) => void,
): ContextMenuItem[] {
  const items: ContextMenuItem[] = [];
  let separate = false;
  for (const entry of entries) {
    if (!isItem(entry)) {
      separate = items.length > 0;
      continue;
    }
    items.push({
      id: entry.id,
      label: entry.label,
      danger: entry.danger,
      disabled: entry.disabledReason,
      icon: checkMark(entry.checked),
      separatorBefore: separate,
      onSelect: () => onPick(entry.id),
    });
    separate = false;
  }
  return items;
}

/**
 * Menu chuột phải của Tài liệu (và module khác dựng tập hành động riêng, vd. Tài chính). Vẽ bằng hộp menu chung của ERP
 * (`ContextMenuPopup`): kẹp trong khung nhìn; ↑ ↓ Home End chọn mục, Enter/Space chạy, Esc đóng và trả focus, Tab đóng;
 * bấm ra ngoài, cuộn, đổi cỡ cửa sổ cũng đóng. Mục có `disabledReason` vẫn chọn được bằng phím để đọc lý do nhưng không chạy.
 */
export function ContextMenu<TAction extends string = MenuActionId>({ anchor, entries, label, onClose, onPick }: ContextMenuProps<TAction>) {
  const onPickRef = useRef(onPick);
  onPickRef.current = onPick;
  const sections = useMemo(
    () => [{ id: 'menu', items: toContextMenuItems(entries, (id: TAction) => onPickRef.current(id)) }],
    [entries],
  );
  return <ContextMenuPopup anchor={anchor} sections={sections} label={label} onClose={onClose} />;
}
