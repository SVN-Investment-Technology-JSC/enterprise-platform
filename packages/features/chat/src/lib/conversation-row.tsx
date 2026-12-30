'use client';

import { addContextMenuSection, isContextMenuRootActive } from '@enterprise-platform/shared-ui/context-menu';
import { MoreHorizontal } from 'lucide-react';
import { useCallback, useRef, useState, type ReactNode } from 'react';
import styles from './chat.module.scss';
import { ConversationMenu } from './conversation-menu';
import type { MenuItemSpec } from './conversation-prefs';
import { useTouchHold } from './use-long-press';

/**
 * Một dòng của danh sách cuộc trò chuyện kèm menu tuỳ chọn: bấm chuột phải, nút "…" (hiện khi rê chuột/tab tới; màn cảm ứng luôn hiện), nhấn giữ trên màn
 * cảm ứng, hoặc phím Menu / Shift+F10. Dùng chung cho chat nội bộ và trao đổi công việc. Nút chính và nút "…" là hai nút anh em (không lồng nhau).
 */
export function ConversationRow({
  label,
  className,
  active,
  onOpen,
  buildMenu,
  children,
  trailing,
  rowClassName,
}: {
  /** Tên cuộc trò chuyện, dùng cho nhãn truy cập của menu. */
  label: string;
  className: string;
  active: boolean;
  onOpen: () => void;
  buildMenu: () => MenuItemSpec[];
  children: ReactNode;
  /** Nút phụ đứng cạnh nút chính (anh em, không lồng), ví dụ "Xem chi tiết công việc" trong trợ lý. Vắng thì dòng như cũ. */
  trailing?: ReactNode;
  /** Lớp thêm cho dòng ngoài cùng (chừa chỗ cho `trailing`). */
  rowClassName?: string;
}) {
  const [point, setPoint] = useState<{ x: number; y: number } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setPoint(null), []);
  // Nhấn giữ trên màn cảm ứng mở menu tại chỗ ngón tay (như chuột phải); nhấc tay sau đó không mở cuộc trò chuyện.
  const heldAt = useRef(0);
  const hold = useTouchHold<true>((_target, at) => {
    heldAt.current = Date.now();
    setPoint({ x: at.x, y: at.y });
  }, () => true);

  return (
    <div
      ref={root}
      role="listitem"
      className={rowClassName ? `${styles.itemRow} ${rowClassName}` : styles.itemRow}
      data-menu-open={point ? 'true' : undefined}
      {...hold.handlers}
      onContextMenu={(event) => {
        // Android còn bắn `contextmenu` sau cú nhấn giữ vừa mở menu: bỏ qua để không mở thêm menu thứ hai.
        if (Date.now() - heldAt.current < 1_500) {
          event.preventDefault();
          return;
        }
        // Có menu chung của ứng dụng: góp mục của cuộc trò chuyện vào đó (kèm mục chung của màn).
        if (isContextMenuRootActive()) {
          addContextMenuSection(event, () => ({ id: 'conversation', title: label, items: buildMenu() }));
          return;
        }
        event.preventDefault();
        // Phím Menu / Shift+F10 sinh sự kiện không có toạ độ chuột: mở ngay dưới dòng.
        if (event.clientX === 0 && event.clientY === 0) {
          const rect = root.current?.getBoundingClientRect();
          setPoint({ x: (rect?.left ?? 0) + 24, y: (rect?.top ?? 0) + (rect?.height ?? 0) });
        } else setPoint({ x: event.clientX, y: event.clientY });
      }}
    >
      <button
        type="button"
        aria-current={active ? 'true' : undefined}
        className={className}
        // Nhấn giữ không bật khung "sao chép/chia sẻ" của iOS đè lên menu của dòng.
        style={{ WebkitTouchCallout: 'none' }}
        onClick={() => {
          if (hold.consumeFired()) return;
          onOpen();
        }}
      >
        {children}
      </button>
      {trailing}
      <button
        type="button"
        className={styles.itemMore}
        aria-label={`Tuỳ chọn cuộc trò chuyện ${label}`}
        title="Tuỳ chọn"
        aria-haspopup="menu"
        aria-expanded={point ? true : undefined}
        onClick={(event) => {
          event.stopPropagation();
          const rect = event.currentTarget.getBoundingClientRect();
          setPoint(point ? null : { x: rect.right - 8, y: rect.bottom + 4 });
        }}
      >
        <MoreHorizontal aria-hidden="true" />
      </button>
      {point ? <ConversationMenu x={point.x} y={point.y} label={`Tuỳ chọn ${label}`} items={buildMenu()} onClose={close} /> : null}
    </div>
  );
}
