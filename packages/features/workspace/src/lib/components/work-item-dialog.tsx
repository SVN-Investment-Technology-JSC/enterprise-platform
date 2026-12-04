'use client';

import type { WorkItem } from '@enterprise-platform/contracts-workspace';
import { ArrowLeft, History, Plus, X } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  formatShortDate,
  workItemStatusLabel,
  workItemStatusTone,
} from '../workspace-labels';
import styles from '../workspace.module.scss';
import { Button } from '../ui/button';
import { Tooltip } from './tooltip';
import { useDirectory } from './use-directory';

export interface WorkItemDialogProps {
  readonly item: WorkItem;
  /** Chữ trên dải đầu, ví dụ "Chi tiết công việc · TA-3.1". */
  readonly heading: string;
  /** Đang có ngăn trao đổi, menu hay form mở đè lên: Esc dành cho chúng. */
  readonly escapeBlocked: boolean;
  readonly onClose: () => void;
  /** Đi từ một việc khác sang: nút quay lại việc đó (lùi lịch sử trình duyệt). */
  readonly back?: { readonly label: string; readonly onBack: () => void };
  /** Cột chính: khối đầu, mô tả, việc con, phụ thuộc, tài liệu. */
  readonly children: ReactNode;
  /** Cột phụ bên phải, ví dụ lịch sử hoạt động. */
  readonly aside: ReactNode;
  /** Lớp thêm cho lớp phủ, ví dụ khi hộp mở từ khung xem nhanh dự án (cần nằm trên khung đó). */
  readonly overlayClassName?: string;
  /**
   * Hiện ngay tại chỗ như một trang, KHÔNG phải hộp nổi: không lớp phủ, không cổng ra `document.body`, không đóng khi bấm nền hay
   * Esc; chỉ có nút X khi truyền `onDismiss`. Dùng cho khung chi tiết công việc của trợ lý máy tính. Mặc định `false`: hộp nổi như cũ.
   */
  readonly inline?: boolean;
  /**
   * Chỉ dạng trang: có thì dải đầu có nút X để đóng khung chứa trang (khung chi tiết của trợ lý: báo app thu khung). Vắng thì không có X.
   */
  readonly onDismiss?: () => void;
}

/**
 * Hộp chi tiết của một công việc, mở đè lên trang dự án khi bấm một dòng
 * trong bảng WBS.
 *
 * Nằm dưới ngăn trao đổi, menu chuột phải và các form (z-index thấp hơn), vì
 * những thứ đó mở ra từ chính hộp này.
 */
export function WorkItemDialog({
  item,
  heading,
  escapeBlocked,
  onClose,
  back,
  children,
  aside,
  overlayClassName,
  inline = false,
  onDismiss,
}: WorkItemDialogProps) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  // Dạng trang hẹp (khung chi tiết của trợ lý): cột lịch sử hoạt động ẩn, nút "Lịch sử" ở dải đầu mở nó thành ngăn trượt bên phải.
  const [asideOpen, setAsideOpen] = useState(false);

  useEffect(() => {
    // Dạng trang không có gì để đóng bằng Esc.
    if (inline) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || escapeBlocked) return;
      // Form sửa hay xác nhận đang mở đè lên thì Esc là của form đó.
      if (document.querySelector('[role="dialog"][aria-modal="true"]:not([data-work-item])')) {
        return;
      }
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [escapeBlocked, inline, onClose]);

  if (!mounted) return null;

  const content = (
    <div
      className={inline ? styles.itemOverlayInline : overlayClassName ? `${styles.itemOverlay} ${overlayClassName}` : styles.itemOverlay}
      role={inline ? undefined : 'presentation'}
      onMouseDown={inline ? undefined : onClose}
    >
      <div
        className={inline ? `${styles.itemDialog} ${styles.itemDialogInline}${asideOpen ? ` ${styles.itemDialogAsideOpen}` : ''}` : styles.itemDialog}
        // Dạng trang không chặn thao tác ngoài nó nên không phải hộp thoại modal.
        role={inline ? 'region' : 'dialog'}
        aria-modal={inline ? undefined : true}
        aria-label={`${item.code} · ${item.title}`}
        data-work-item
        onMouseDown={inline ? undefined : (event) => event.stopPropagation()}
      >
        <header className={styles.itemDialogHead}>
          {back ? (
            <Tooltip content={`Quay lại ${back.label}`}>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="flex-none bg-white/15 font-semibold text-white hover:bg-white/25 hover:text-white"
                onClick={back.onBack}
              >
                <ArrowLeft size={15} /> {back.label}
              </Button>
            </Tooltip>
          ) : null}
          <span className={styles.itemDialogHeading}>{heading}</span>
          {inline ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className={`${styles.itemDialogAsideToggle} flex-none bg-white/15 font-semibold text-white hover:bg-white/25 hover:text-white`}
              aria-expanded={asideOpen}
              aria-controls="work-item-dialog-aside"
              onClick={() => setAsideOpen((open) => !open)}
            >
              <History size={15} aria-hidden /> {asideOpen ? 'Ẩn lịch sử' : 'Lịch sử'}
            </Button>
          ) : null}
          {inline && onDismiss ? (
            <Tooltip content="Đóng khung chi tiết">
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="flex-none bg-white/15 text-white hover:bg-white/25 hover:text-white"
                aria-label="Đóng khung chi tiết"
                onClick={onDismiss}
              >
                <X size={16} />
              </Button>
            </Tooltip>
          ) : null}
          {inline ? null : (
            <Tooltip content="Đóng (Esc)">
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="bg-white/15 text-white hover:bg-white/25 hover:text-white"
                aria-label="Đóng"
                onClick={onClose}
              >
                <X size={16} />
              </Button>
            </Tooltip>
          )}
        </header>
        <div className={styles.itemDialogBody}>
          <div className={styles.itemDialogMain}>{children}</div>
          <aside id={inline ? 'work-item-dialog-aside' : undefined} className={styles.itemDialogAside}>
            {aside}
          </aside>
        </div>
      </div>
    </div>
  );
  return inline ? content : createPortal(content, document.body);
}

/** Danh sách việc con trực tiếp, có lối thêm việc con ngay tại chỗ. */
export function ChildItems({
  items,
  parent,
  canAdd,
  onOpen,
  onAdd,
}: {
  items: readonly WorkItem[];
  parent: WorkItem;
  canAdd: boolean;
  onOpen: (item: WorkItem) => void;
  onAdd: () => void;
}) {
  const directory = useDirectory();
  const children = items
    .filter((item) => item.parentId === parent.id)
    .sort((a, b) => a.sortOrder - b.sortOrder || a.code.localeCompare(b.code, 'vi'));
  const done = children.filter((item) => item.status === 'done').length;

  // Chưa có việc con thì không chiếm chỗ: nút "Thêm công việc con" đã có ở khối đầu.
  if (children.length === 0) return null;

  return (
    <section className={styles.panel}>
      <h3>
        Công việc con <span className={styles.muted}>· {`${done}/${children.length}`}</span>
      </h3>
      <ul className={styles.childList}>
        {children.map((child) => {
          const tone = workItemStatusTone(child);
          return (
            <li key={child.id}>
              <button type="button" className={styles.childRow} onClick={() => onOpen(child)}>
                <span className={styles.treeCode}>{child.code}</span>
                <span className={styles.treeTitle}>{child.title}</span>
                <span className={styles.muted}>
                  {child.assigneeUserId ? directory.nameOf(child.assigneeUserId) : 'Chưa giao'}
                </span>
                <span className={styles.muted}>{formatShortDate(child.plannedEnd)}</span>
                <span className={styles.pill} style={{ background: tone.bg, color: tone.fg }}>
                  {workItemStatusLabel(child)}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {canAdd ? (
        <Button type="button" variant="ghost" size="sm" onClick={onAdd}>
          <Plus size={13} /> Thêm việc con
        </Button>
      ) : null}
    </section>
  );
}
