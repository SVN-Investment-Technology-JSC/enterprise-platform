'use client';

/**
 * Đổi thứ tự một danh sách hàng bằng tay nắm: kéo thả bằng chuột (kéo thả của trình duyệt) hoặc phím mũi tên lên, xuống
 * khi đang ở tay nắm. Hook không giữ thứ tự: màn cha nhận `onReorder(khoá theo thứ tự mới)` rồi truyền lại `keys`.
 * Dùng cho bảng dòng hàng và "Nội dung in kèm" của báo giá. Không hỗ trợ thiết bị cảm ứng.
 */
import { GripVertical } from 'lucide-react';
import { useLayoutEffect, useRef, useState, type DragEvent, type HTMLAttributes, type KeyboardEvent } from 'react';
import local from './quote-workspace.module.scss';

export type DropEdge = 'before' | 'after';

/** Kiểu dữ liệu riêng: thả nhầm vào ô nhập nào đó trên trang thì không chèn chữ vào ô. */
const DRAG_TYPE = 'application/x-crm-row';

/** Danh sách khoá sau khi đưa `key` tới trước hoặc sau `target`; vị trí không đổi hoặc khoá lạ thì `null`. */
export function moveKey(keys: readonly string[], key: string, target: string, edge: DropEdge): string[] | null {
  if (key === target || !keys.includes(key) || !keys.includes(target)) return null;
  const rest = keys.filter((item) => item !== key);
  const at = rest.indexOf(target) + (edge === 'after' ? 1 : 0);
  if (at === keys.indexOf(key)) return null;
  return [...rest.slice(0, at), key, ...rest.slice(at)];
}

export interface RowReorder {
  /** Thuộc tính cho phần tử hàng (nơi nhận thả). */
  readonly rowProps: (key: string) => Pick<HTMLAttributes<HTMLElement>, 'onDragOver' | 'onDrop'>;
  /** Lớp của hàng: vạch xanh ở chỗ sẽ thả, mờ hàng đang kéo. */
  readonly rowClass: (key: string) => string;
  /** Thuộc tính cho `RowHandle`. */
  readonly handleProps: (key: string) => RowHandleBinding;
  /** Câu báo vị trí mới, đặt trong vùng `role="status"`. */
  readonly announcement: string;
}

export interface RowHandleBinding {
  readonly disabled: boolean;
  readonly bind: (element: HTMLElement | null) => void;
  readonly onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
  readonly onDragStart: (event: DragEvent<HTMLElement>) => void;
  readonly onDragEnd: () => void;
}

export function useRowReorder({
  keys,
  disabled = false,
  onReorder,
}: {
  /** Khoá các hàng theo thứ tự đang hiện. */
  keys: readonly string[];
  disabled?: boolean;
  onReorder: (nextKeys: string[]) => void;
}): RowReorder {
  const [dragging, setDragging] = useState<string | null>(null);
  const [mark, setMark] = useState<{ readonly key: string; readonly edge: DropEdge } | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const handles = useRef(new Map<string, HTMLElement>());
  /** Tay nắm vừa dùng phím: hàng đổi chỗ trong DOM thì trình duyệt bỏ focus, phải trả lại. */
  const refocus = useRef<string | null>(null);
  const order = keys.join('\n');

  useLayoutEffect(() => {
    if (!refocus.current) return;
    // Người dùng đã sang chỗ khác thì thôi, không giành focus.
    if (document.activeElement && document.activeElement !== document.body) return;
    handles.current.get(refocus.current)?.focus();
  }, [order]);

  const stop = () => {
    setDragging(null);
    setMark(null);
  };
  const commit = (key: string, next: string[] | null) => {
    if (!next || disabled) return;
    setAnnouncement(`Đã chuyển tới vị trí ${next.indexOf(key) + 1} trên ${next.length}.`);
    onReorder(next);
  };
  const edgeOf = (event: DragEvent<HTMLElement>): DropEdge => {
    const rect = event.currentTarget.getBoundingClientRect();
    return event.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
  };

  return {
    announcement,
    rowClass: (key) =>
      [
        dragging === key ? local.rowDragging : '',
        dragging && mark?.key === key ? (mark.edge === 'before' ? local.dropBefore : local.dropAfter) : '',
      ]
        .filter(Boolean)
        .join(' '),
    rowProps: (key) => ({
      onDragOver: (event) => {
        // Chỉ nhận hàng của chính danh sách này; tệp, chữ kéo từ ngoài vào thì bỏ qua.
        if (!dragging || disabled) return;
        event.preventDefault();
        const edge = edgeOf(event);
        const next = moveKey(keys, dragging, key, edge) ? { key, edge } : null;
        if (next?.key !== mark?.key || next?.edge !== mark?.edge) setMark(next);
      },
      onDrop: (event) => {
        if (!dragging) return;
        event.preventDefault();
        stop();
        commit(dragging, moveKey(keys, dragging, key, edgeOf(event)));
      },
    }),
    handleProps: (key) => ({
      disabled,
      bind: (element) => {
        if (element) handles.current.set(key, element);
        else handles.current.delete(key);
      },
      onKeyDown: (event) => {
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
        event.preventDefault();
        event.stopPropagation();
        if (disabled) return;
        const up = event.key === 'ArrowUp';
        const target = keys[keys.indexOf(key) + (up ? -1 : 1)];
        if (target === undefined) return;
        refocus.current = key;
        commit(key, moveKey(keys, key, target, up ? 'before' : 'after'));
      },
      onDragStart: (event) => {
        if (disabled) {
          event.preventDefault();
          return;
        }
        refocus.current = null;
        setDragging(key);
        event.dataTransfer?.setData(DRAG_TYPE, key);
        if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
        const row = event.currentTarget.closest<HTMLElement>('[data-reorder-row], tr');
        if (row) event.dataTransfer?.setDragImage?.(row, 16, 16);
      },
      onDragEnd: stop,
    }),
  };
}

/** Tay nắm của một hàng. Khoá bằng `aria-disabled` để không mất focus trong lúc lưu. */
export function RowHandle({ label, hint, binding }: { label: string; hint?: string; binding: RowHandleBinding }) {
  return (
    // `span` chứ không phải `button`: Firefox không cho kéo thẻ `button`.
    <span
      ref={binding.bind}
      className={binding.disabled ? `${local.rowHandle} ${local.rowHandleDisabled}` : local.rowHandle}
      role="button"
      tabIndex={0}
      draggable={!binding.disabled}
      aria-label={label}
      aria-disabled={binding.disabled}
      title={hint ?? 'Kéo để đổi vị trí, hoặc bấm phím mũi tên lên, xuống'}
      onKeyDown={binding.onKeyDown}
      onDragStart={binding.onDragStart}
      onDragEnd={binding.onDragEnd}
    >
      <GripVertical size={16} aria-hidden="true" />
    </span>
  );
}

/** Vùng đọc màn hình báo vị trí mới. */
export function ReorderStatus({ reorder }: { reorder: RowReorder }) {
  return (
    <span className={local.srOnly} role="status">
      {reorder.announcement}
    </span>
  );
}
