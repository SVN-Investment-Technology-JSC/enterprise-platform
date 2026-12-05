'use client';

import { documentDragProps } from '@enterprise-platform/shared-ui';
import { Paperclip } from 'lucide-react';
import styles from '../workspace.module.scss';
import { Tooltip } from './tooltip';

/** Tên hiện khi tài liệu đính kèm không còn trong danh sách của dự án (đã xoá hoặc chưa nạp). */
export const UNKNOWN_ATTACHMENT_NAME = 'Tài liệu đính kèm';

/**
 * Các tệp đính kèm của một tin: mỗi tệp một nhãn nhỏ, xuống dòng khi nhiều. Không vẽ gì khi tin không có tệp.
 *
 * Tệp đính kèm của trao đổi công việc là TÀI LIỆU của dự án: có `documentIds` (cùng thứ tự với `names`) và `projectId` thì mỗi nhãn kéo
 * được (`documentDragProps`) sang ô soạn chat — trong trợ lý máy tính là từ trang chi tiết công việc sang ô chat ở khung hay cửa sổ tách,
 * đính kèm theo tham chiếu (không tải lại tệp) như kéo một dòng ở tab Tài liệu. Tài liệu không còn (tên mặc định) thì không kéo được.
 */
export function ChatAttachments({
  names,
  documentIds,
  projectId,
}: {
  names: readonly string[];
  documentIds?: readonly string[];
  projectId?: string;
}) {
  if (names.length === 0) return null;
  return (
    <div className={styles.chatAttachmentList}>
      {names.map((name, index) => {
        const documentId = documentIds?.[index];
        const drag =
          documentId && projectId !== undefined && name !== UNKNOWN_ATTACHMENT_NAME
            ? documentDragProps({ projectId, documentId, name })
            : {};
        return (
          <Tooltip key={`${index}:${name}`} content={drag.draggable ? `${name} · kéo sang ô chat để đính kèm` : name}>
            <p className={drag.draggable ? `${styles.chatAttachment} ${styles.chatAttachmentDraggable}` : styles.chatAttachment} {...drag}>
              <Paperclip size={12} aria-hidden /> <span>{name}</span>
            </p>
          </Tooltip>
        );
      })}
    </div>
  );
}
