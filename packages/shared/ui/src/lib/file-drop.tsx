'use client';

import {
  createElement,
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type HTMLAttributes,
  type ReactNode,
} from 'react';
import styles from './file-drop.module.css';

/**
 * Kéo tệp từ máy thả vào ô đính kèm của biểu mẫu (phiếu quy trình, phiếu thu chi...). Chỉ nhận TỆP: kéo chữ, liên kết hay dòng
 * tài liệu nội bộ thì bỏ qua để trình duyệt/thành phần khác xử lý như cũ. Ô nhận cả tệp lẫn tài liệu Workspace (chat, tab tài
 * liệu) dùng `useDocumentDrop` trong `document-drag.ts`.
 *
 * - `useFileDrop(...)`: trạng thái đang kéo qua + bốn sự kiện gắn vào vùng nhận.
 * - `FileDropZone`: vùng nhận dựng sẵn, đang kéo qua thì phủ viền nét đứt + chữ "Thả tệp vào đây".
 * - `fileDropGuardProps`: gắn vào khung biểu mẫu để tệp thả trượt ra ngoài vùng nhận không làm trình duyệt mở tệp (mất dữ liệu
 *   đang nhập).
 */

/** Lượt kéo đang qua có mang tệp từ máy không. Lúc kéo qua chỉ đọc được `types`, chưa đọc được tệp. */
export function hasDraggedFiles(transfer: DataTransfer | null | undefined): boolean {
  return transfer?.types ? Array.from(transfer.types).includes('Files') : false;
}

/** Tệp có khớp chuỗi `accept` của ô chọn tệp không (".pdf", "image/*", "application/pdf"...). `accept` trống là nhận mọi tệp. */
export function matchesAccept(file: File, accept?: string): boolean {
  const rules = (accept ?? '')
    .split(',')
    .map((rule) => rule.trim().toLowerCase())
    .filter(Boolean);
  if (rules.length === 0) return true;
  const name = file.name.toLowerCase();
  const type = (file.type || '').toLowerCase();
  return rules.some((rule) => {
    if (rule.startsWith('.')) return name.endsWith(rule);
    if (rule.endsWith('/*')) return type.startsWith(rule.slice(0, -1));
    return type === rule;
  });
}

/**
 * Lọc tệp vừa thả như ô chọn tệp lọc: bỏ tệp sai định dạng (`accept`), ô một tệp thì lấy tệp đầu. Trả về tệp nhận được và các
 * câu báo cho người dùng (rỗng khi nhận đủ).
 */
export function pickDroppedFiles(
  dropped: readonly File[],
  { accept, multiple = true }: { readonly accept?: string; readonly multiple?: boolean } = {},
): { files: File[]; notices: string[] } {
  const notices: string[] = [];
  const accepted = dropped.filter((file) => matchesAccept(file, accept));
  const rejected = dropped.filter((file) => !matchesAccept(file, accept));
  if (rejected.length > 0) {
    notices.push(
      `Bỏ qua ${rejected.length} tệp không đúng định dạng: ${rejected.map((file) => file.name).join(', ')}.`,
    );
  }
  if (!multiple && accepted.length > 1) {
    notices.push(`Ô này chỉ nhận một tệp mỗi lần; đã lấy tệp đầu tiên "${accepted[0]?.name ?? ''}".`);
    return { files: accepted.slice(0, 1), notices };
  }
  return { files: accepted, notices };
}

export interface FileDropOptions {
  /** Không nhận thả (ô bị khoá, chỉ xem, đang tải...). Sự kiện để nổi lên khung ngoài (`fileDropGuardProps`). */
  readonly disabled?: boolean;
  /** Ô nhận nhiều tệp (mặc định có). `false`: thả nhiều tệp thì lấy tệp đầu và báo. */
  readonly multiple?: boolean;
  /** Cùng chuỗi `accept` của ô chọn tệp: tệp sai định dạng bị bỏ và báo. */
  readonly accept?: string;
  /** Tệp nhận được, đi đúng đường của nút chọn tệp. Không gọi khi không còn tệp nào hợp lệ. */
  readonly onFiles: (files: File[]) => void;
  /** Câu báo khi bỏ bớt tệp (sai định dạng, ô một tệp). */
  readonly onNotice?: (message: string) => void;
}

export interface FileDropHandlers {
  readonly onDragEnter: (event: DragEvent<HTMLElement>) => void;
  readonly onDragOver: (event: DragEvent<HTMLElement>) => void;
  readonly onDragLeave: (event: DragEvent<HTMLElement>) => void;
  readonly onDrop: (event: DragEvent<HTMLElement>) => void;
}

/**
 * Vùng nhận tệp kéo thả. `dragging` bật khi tệp đang kéo qua vùng (đếm vào/ra nên đi qua phần tử con không nhấp nháy), tắt khi
 * kéo ra, khi thả, khi vùng bị khoá, và khi lượt kéo kết thúc ở nơi khác. Vùng đang nhận chặn sự kiện nổi lên, nên vùng lồng
 * bên trong (đầu việc trong khung xử lý) nhận trước vùng ngoài.
 */
export function useFileDrop(options: FileDropOptions): { dragging: boolean; dropProps: FileDropHandlers } {
  const { disabled, accept, multiple, onFiles, onNotice } = options;
  const [over, setOver] = useState(false);
  const depth = useRef(0);

  useEffect(() => {
    if (!over) return undefined;
    // Thả ở nơi khác hoặc lượt kéo bị huỷ khi chưa kịp nhận `dragleave`: tắt chỉ báo, đừng để viền sáng treo.
    const reset = () => {
      depth.current = 0;
      setOver(false);
    };
    window.addEventListener('drop', reset, true);
    window.addEventListener('dragend', reset, true);
    return () => {
      window.removeEventListener('drop', reset, true);
      window.removeEventListener('dragend', reset, true);
    };
  }, [over]);

  useEffect(() => {
    if (!disabled) return;
    depth.current = 0;
    setOver(false);
  }, [disabled]);

  const accepts = (event: DragEvent<HTMLElement>) => !disabled && hasDraggedFiles(event.dataTransfer);

  return {
    dragging: over && !disabled,
    dropProps: {
      onDragEnter: (event) => {
        if (!accepts(event)) return;
        event.preventDefault();
        event.stopPropagation();
        depth.current += 1;
        setOver(true);
      },
      onDragOver: (event) => {
        if (!accepts(event)) return;
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = 'copy';
        setOver(true);
      },
      onDragLeave: (event) => {
        if (!accepts(event)) return;
        event.stopPropagation();
        depth.current = Math.max(0, depth.current - 1);
        if (depth.current === 0) setOver(false);
      },
      onDrop: (event) => {
        if (!accepts(event)) return;
        event.preventDefault();
        event.stopPropagation();
        depth.current = 0;
        setOver(false);
        const picked = pickDroppedFiles(Array.from(event.dataTransfer.files), { accept, multiple });
        for (const notice of picked.notices) onNotice?.(notice);
        if (picked.files.length > 0) onFiles(picked.files);
      },
    },
  };
}

/**
 * Gắn vào khung biểu mẫu (cửa sổ hồ sơ, form phiếu): tệp thả trượt ra ngoài vùng nhận thì không làm gì (con trỏ "cấm"), thay vì
 * trình duyệt mở tệp và bỏ mất dữ liệu đang nhập. Kéo chữ, kéo dòng nội bộ không bị ảnh hưởng.
 */
export const fileDropGuardProps: Pick<FileDropHandlers, 'onDragOver' | 'onDrop'> = {
  onDragOver: (event) => {
    if (!hasDraggedFiles(event.dataTransfer)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'none';
  },
  onDrop: (event) => {
    if (!hasDraggedFiles(event.dataTransfer)) return;
    event.preventDefault();
  },
};

type ZoneTag = 'div' | 'li' | 'article' | 'section';

export interface FileDropZoneProps
  extends FileDropOptions,
    Omit<HTMLAttributes<HTMLElement>, 'onDragEnter' | 'onDragOver' | 'onDragLeave' | 'onDrop' | 'children'> {
  /** Thẻ của vùng (mặc định `div`), để giữ đúng cấu trúc danh sách/thẻ của nơi dùng. */
  readonly as?: ZoneTag;
  /** Chữ phủ lên vùng khi đang kéo tệp qua. */
  readonly label?: string;
  readonly children?: ReactNode;
}

/**
 * Vùng nhận tệp dựng sẵn: bọc phần đính kèm (hay cả biểu mẫu). Đang kéo tệp qua thì phủ lớp sáng viền nét đứt và chữ "Thả tệp
 * vào đây"; lớp phủ không bắt chuột nên lượt thả vẫn tới vùng. Nút chọn tệp bên trong giữ nguyên.
 */
export function FileDropZone({
  as = 'div',
  label = 'Thả tệp vào đây',
  disabled,
  multiple,
  accept,
  onFiles,
  onNotice,
  className,
  children,
  ...rest
}: FileDropZoneProps) {
  const { dragging, dropProps } = useFileDrop({ disabled, multiple, accept, onFiles, onNotice });
  return createElement(
    as,
    {
      ...rest,
      ...dropProps,
      className: [className, dragging ? styles.dropping : undefined].filter(Boolean).join(' ') || undefined,
      'data-file-dropping': dragging ? 'true' : undefined,
    },
    children,
    dragging ? (
      <div className={styles.dropHint} data-file-drop-hint="">
        <span className={styles.dropLabel}>{label}</span>
      </div>
    ) : null,
  );
}
