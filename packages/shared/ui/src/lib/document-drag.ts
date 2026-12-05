'use client';

import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react';
import { getDesktopHost, postToHost, type DesktopHost } from './desktop-assistant/desktop-bridge';
import {
  DOCUMENT_DRAG_MIME,
  encodeDocumentDrag,
  parseDocumentDrag,
  type DraggedDocument,
} from './document-drag-payload';

/**
 * Kéo thả tài liệu giữa các thành phần (và giữa hai WebView của trợ lý). Phần thuần (dạng chuỗi) ở `document-drag-payload.ts`.
 *
 * - NGUỒN: `documentDragProps(...)` gắn vào dòng tài liệu (`draggable` + `onDragStart`). Trong trợ lý còn báo app (`doc-drag`) để app
 *   chuyển cho trang bên kia, phòng khi WebView2 không đưa dữ liệu kéo qua được ranh giới hai WebView.
 * - NHẬN: `useDocumentDrop(...)` cho ô soạn/khung thả: nhận cả TỆP từ Windows lẫn TÀI LIỆU, và cho biết đang kéo qua để hiện chỉ báo.
 */

/** Tài liệu đang được kéo ở trang KHÁC của trợ lý (app báo qua cầu nối); `null` khi không có. */
let bridged: DraggedDocument | null = null;
const listeners = new Set<() => void>();

function setBridged(next: DraggedDocument | null): void {
  bridged = next;
  for (const listener of [...listeners]) listener();
}

/** Chỉ dùng trong kiểm thử. */
export function resetDocumentDragForTest(): void {
  bridged = null;
  listeners.clear();
  installedOn = undefined;
}

let installedOn: DesktopHost | undefined;

/** Nghe tin `doc-drag` của app (idempotent): trang bên kia bắt đầu/kết thúc kéo một tài liệu. */
export function ensureDocumentDragBridge(host: DesktopHost | undefined = getDesktopHost()): void {
  if (!host || installedOn === host) return;
  installedOn = host;
  host.addEventListener('message', (event) => {
    let value: unknown = event.data;
    if (typeof value === 'string') {
      try {
        value = JSON.parse(value);
      } catch {
        return;
      }
    }
    if (typeof value !== 'object' || value === null || (value as { type?: unknown }).type !== 'doc-drag') return;
    const payload = (value as { payload?: unknown }).payload;
    const parsed = typeof payload === 'string' ? parseDocumentDrag(payload) : null;
    setBridged(parsed);
  });
}

/** Thuộc tính cho dòng tài liệu kéo được. Bỏ qua (`{}`) khi không có id hợp lệ hoặc tài liệu chưa tải lên xong. */
export function documentDragProps(document: DraggedDocument | null): {
  draggable?: true;
  onDragStart?: (event: DragEvent<HTMLElement>) => void;
} {
  if (!document) return {};
  const payload = encodeDocumentDrag(document);
  if (!payload) return {};
  return {
    draggable: true,
    onDragStart: (event) => {
      const transfer = event.dataTransfer;
      transfer.effectAllowed = 'copy';
      transfer.setData('text/plain', payload);
      transfer.setData(DOCUMENT_DRAG_MIME, JSON.stringify({ ...document, projectId: document.projectId }));
      const host = getDesktopHost();
      if (host) {
        postToHost(host, { type: 'doc-drag', payload });
        // Giữ phần tử ngay bây giờ: `currentTarget` của sự kiện React thành `null` sau khi xử lý xong, lúc `dragend` tới thì không còn.
        const element = event.currentTarget;
        const end = () => {
          postToHost(host, { type: 'doc-drag', payload: null });
          element.removeEventListener('dragend', end);
        };
        element.addEventListener('dragend', end);
      }
    },
  };
}

/** Đọc tài liệu đang kéo từ lượt thả; thiếu thì lấy từ tin của app (kéo từ trang bên kia). */
export function documentFromDrop(transfer: DataTransfer | null | undefined): DraggedDocument | null {
  const fromText = parseDocumentDrag(transfer?.getData('text/plain'));
  if (fromText) {
    let meta: Partial<DraggedDocument> = {};
    try {
      meta = JSON.parse(transfer?.getData(DOCUMENT_DRAG_MIME) || '{}') as Partial<DraggedDocument>;
    } catch {
      meta = {};
    }
    return {
      ...fromText,
      ...(typeof meta.name === 'string' ? { name: meta.name } : {}),
      ...(typeof meta.contentType === 'string' ? { contentType: meta.contentType } : {}),
      ...(typeof meta.sizeBytes === 'number' ? { sizeBytes: meta.sizeBytes } : {}),
    };
  }
  return bridged;
}

/** Lượt kéo đang qua có phải tài liệu (hoặc tệp) để nhận không; lúc kéo qua chỉ đọc được `types`, chưa đọc được nội dung. */
export function dragKind(transfer: DataTransfer | null | undefined): 'files' | 'document' | null {
  const types = transfer?.types ? [...transfer.types] : [];
  if (types.includes('Files')) return 'files';
  if (types.includes(DOCUMENT_DRAG_MIME) || bridged) return 'document';
  return null;
}

export interface DocumentDropOptions {
  /** Không nhận (đang sửa tin, chưa có chỗ đính kèm...). */
  readonly disabled?: boolean;
  /** Có nhận TÀI LIỆU kéo từ nơi khác không (mặc định có); đặt `false` cho vùng chỉ nhận tệp từ Windows. */
  readonly documents?: boolean;
  readonly onFiles: (files: File[]) => void;
  readonly onDocument: (document: DraggedDocument) => void;
}

/**
 * Vùng nhận kéo thả. Trả về `over` (đang kéo qua, để hiện viền sáng + "Thả để đính kèm") và các sự kiện gắn vào phần tử. `over` tắt khi
 * thả, khi chuột rời vùng (kể cả rời qua phần tử con thì không nhấp nháy: đếm vào/ra), và khi lượt kéo kết thúc ở nơi khác.
 */
export function useDocumentDrop({ disabled, documents = true, onFiles, onDocument }: DocumentDropOptions) {
  const [over, setOver] = useState(false);
  const depth = useRef(0);
  const [, force] = useState(0);

  useEffect(() => {
    ensureDocumentDragBridge();
    // App báo lượt kéo ở trang bên kia đã kết thúc (thả ở nơi khác, hoặc huỷ): tắt chỉ báo, đừng để viền sáng treo.
    const refresh = () => {
      if (bridged === null) {
        depth.current = 0;
        setOver(false);
      }
      force((n) => n + 1);
    };
    listeners.add(refresh);
    return () => {
      listeners.delete(refresh);
    };
  }, []);

  const accepts = useCallback(
    (event: DragEvent) => {
      if (disabled) return false;
      const kind = dragKind(event.dataTransfer);
      return kind === 'files' || (kind === 'document' && documents);
    },
    [disabled, documents],
  );

  return {
    over: over && !disabled,
    handlers: {
      onDragEnter: (event: DragEvent<HTMLElement>) => {
        if (!accepts(event)) return;
        depth.current += 1;
        setOver(true);
      },
      onDragOver: (event: DragEvent<HTMLElement>) => {
        if (!accepts(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
        setOver(true);
      },
      onDragLeave: (event: DragEvent<HTMLElement>) => {
        if (!accepts(event)) return;
        depth.current = Math.max(0, depth.current - 1);
        if (depth.current === 0) setOver(false);
      },
      onDrop: (event: DragEvent<HTMLElement>) => {
        depth.current = 0;
        setOver(false);
        if (disabled) return;
        const kind = dragKind(event.dataTransfer);
        const files = [...(event.dataTransfer?.files ?? [])];
        if (files.length > 0) {
          event.preventDefault();
          onFiles(files);
          return;
        }
        const document = kind === 'files' || !documents ? null : documentFromDrop(event.dataTransfer);
        if (document) {
          event.preventDefault();
          onDocument(document);
        }
      },
    },
  };
}
