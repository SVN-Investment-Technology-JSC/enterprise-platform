'use client';

import type {
  ChatEntityType,
  DocumentFolder,
  DocumentSummary,
  ProjectMember,
} from '@enterprise-platform/contracts-workspace';
import { lazy, Suspense, useEffect, useRef } from 'react';
import styles from '../workspace.module.scss';

export interface ChatDrawerProps {
  readonly open: boolean;
  readonly entityType: ChatEntityType;
  readonly entityId: string;
  /** Tiêu đề của node đang mở, ví dụ `CV-003 · Soạn hợp đồng`. */
  readonly title: string;
  /** Thành viên dự án: chỉ những người này được gợi ý khi gõ `@`. */
  readonly members: readonly ProjectMember[];
  readonly canWrite: boolean;
  /** Lời giải thích thay cho ô nhập khi không nhắn được; vắng thì dùng câu mặc định về quyền xem. */
  readonly readOnlyNote?: string;
  /** Tắt nút tải tệp mới lên (dự án đã lưu trữ chặn ghi tài liệu dù vẫn cho nhắn tin). Mặc định bật. */
  readonly canUpload?: boolean;
  readonly currentUserId: string;
  readonly onClose: () => void;
  /** Gọi sau mỗi lần luồng đổi (mở là đã đọc, có tin mới, mình vừa gửi / sửa / xoá), để cây tải lại chấm đỏ. */
  readonly onChanged: () => void;
  /** Tài liệu đã có trong dự án, để chọn nhanh khi đính kèm. */
  readonly documents?: readonly DocumentSummary[];
  /**
   * Thư mục của dự án, để tải tệp mới lên đúng thư mục ngay từ khung trao đổi (nút "Tài liệu dự án" của ô soạn).
   * Nút ảnh / tệp của ô soạn tự xếp tệp vào thư mục của dự án và công việc.
   */
  readonly folders?: readonly DocumentFolder[];
  /** Dự án đang mở, để tệp tải lên được xếp theo dự án và công việc. */
  readonly projectId?: string;
  /** Gọi sau khi có tệp mới vào kho tài liệu (tải lên vào thư mục, hoặc gửi tin kèm tệp), để nơi gọi nạp lại danh sách tài liệu. */
  readonly onDocumentUploaded?: () => void;
  /**
   * Tin cần xem (đi từ thông báo nhắc tên): mở luồng rồi cuộn tới và làm nổi bật nó.
   * Mỗi lần mở chỉ áp một lần; tin nằm quá xa thì giữ trang mới nhất và báo ngắn.
   */
  readonly focusMessageId?: string;
  /**
   * Nằm ngay trong trang (dưới các tab của chi tiết công việc) thay vì ngăn kéo trượt từ cạnh phải: không lớp mờ,
   * không nút đóng, Esc không đóng. Nhận tin, gửi tin, đính kèm, thời gian thực giữ nguyên như ngăn kéo.
   */
  readonly inline?: boolean;
}

/**
 * Thân khung là luồng trao đổi DÙNG CHUNG của chat (bong bóng, menu tin, ô soạn...) nên nặng: tải tách, chỉ khi mở khung lần đầu.
 * Khung chat nổi của trang cũng dùng các phần này nên thường đã có sẵn trong trình duyệt.
 */
const ChatDrawerThread = lazy(() => import('./chat-drawer-thread').then((module) => ({ default: module.ChatDrawerThread })));

/**
 * Trao đổi theo node (công việc hoặc kênh chung của dự án): ngăn kéo trượt từ cạnh phải đè lên nội dung, hoặc nằm ngay trong
 * trang (`inline`). Bên trong là đúng luồng trao đổi của tab "Công việc" trong khung chat nội bộ, nên thao tác tin (menu chuột
 * phải / nút ⋯ / nhấn giữ, thanh nút khi rê chuột, "✓ Đã gửi / Đã xem", ô soạn) là một kiểu với mọi khung chat
 * (`docs/chat-thao-tac-chuan.md`).
 */
export function ChatDrawer(props: ChatDrawerProps) {
  const { open, inline = false, onClose, title } = props;
  const frame = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!open || inline) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      // Esc đang để đóng menu tin, danh sách gợi ý hay hộp thoại thì để chúng đóng trước, ngăn kéo vẫn mở.
      if (frame.current?.querySelector('[role="menu"], [role="listbox"]') || document.querySelector('[aria-modal="true"]')) return;
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, inline, onClose]);

  // Ngăn kéo mở thì ẩn nút chat nổi của khung, vì nút nằm đúng chỗ nút Gửi và che mất nó.
  useEffect(() => {
    if (!open || inline) return undefined;
    document.body.setAttribute('data-side-drawer', 'open');
    return () => document.body.removeAttribute('data-side-drawer');
  }, [open, inline]);

  if (!open) return null;

  // Khung ngoài: ngăn kéo nổi bên phải, hoặc một khối nằm ngay trong trang (`inline`).
  const Frame = inline ? 'section' : 'aside';
  return (
    <>
      {/* Lớp mờ phủ màn bên dưới: chặn bấm nhầm khi ngăn kéo chưa thu, và bấm vào đó thì thu ngăn kéo lại. */}
      {inline ? null : <div className={styles.drawerBackdrop} onClick={onClose} aria-hidden="true" />}
      <Frame
        ref={frame}
        className={inline ? styles.chatInline : styles.drawer}
        role={inline ? undefined : 'complementary'}
        aria-label={`Trao đổi về ${title}`}
      >
        <Suspense fallback={<p className={styles.chatPaneLoading}>Đang tải…</p>}>
          <ChatDrawerThread {...props} inline={inline} />
        </Suspense>
      </Frame>
    </>
  );
}
