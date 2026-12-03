'use client';

import type { ChatAttachmentView } from '@enterprise-platform/contracts-chat';
import { Popconfirm, downloadFromUrl, previewKindOf, useFilePreview, type PreviewFile } from '@enterprise-platform/shared-ui';
import { FileArchive, FileSpreadsheet, FileText, File as FileIcon, ImageUp, X } from 'lucide-react';
import { useCallback, useEffect, useState, type ReactNode, type RefCallback } from 'react';
import { createPortal } from 'react-dom';
import { chatApi } from './chat-api';
import { formatBytes } from './chat-model';
import styles from './chat.module.scss';

interface CachedUrl {
  readonly url: string;
  readonly expiresAt: number;
}

/** URL ký sẵn của tệp có hạn ngắn: nhớ trong trang tới gần lúc hết hạn để cuộn qua lại không xin lại mỗi lần. */
const urls = new Map<string, CachedUrl>();
const inFlight = new Map<string, Promise<string>>();

export function attachmentUrl(id: string, download = false): Promise<string> {
  const key = download ? `${id}:download` : id;
  const cached = urls.get(key);
  if (cached && cached.expiresAt - 30_000 > Date.now()) return Promise.resolve(cached.url);
  const pending = inFlight.get(key);
  if (pending) return pending;
  const request = chatApi
    .attachmentUrl(id, download)
    .then((result) => {
      urls.set(key, { url: result.url, expiresAt: Date.parse(result.expiresAt) });
      return result.url;
    })
    .finally(() => inFlight.delete(key));
  inFlight.set(key, request);
  return request;
}

/** URL ký sẵn của một tệp; `enabled = false` thì chưa xin (ví dụ ô ảnh chưa cuộn tới). */
export function useAttachmentUrl(id: string, enabled = true): string | undefined {
  const [url, setUrl] = useState<string | undefined>(() => urls.get(id)?.url);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    void attachmentUrl(id)
      .then((value) => active && setUrl(value))
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [enabled, id]);
  return url;
}

/** Đã từng hiện trong (gần) khung nhìn chưa: ảnh chỉ xin URL ký sẵn khi cuộn tới, không xin hàng loạt lúc mở luồng tin. */
export function useInView<T extends Element>(): [RefCallback<T>, boolean] {
  const [node, setNode] = useState<T | null>(null);
  const [seen, setSeen] = useState(() => typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (seen || !node) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setSeen(true);
    }, { rootMargin: '160px' });
    observer.observe(node);
    return () => observer.disconnect();
  }, [node, seen]);
  return [setNode, seen];
}

function ImageThumb({ attachment, onOpen }: { attachment: ChatAttachmentView; onOpen: (url: string) => void }) {
  const [ref, inView] = useInView<HTMLButtonElement>();
  const url = useAttachmentUrl(attachment.id, inView);
  return (
    <button ref={ref} type="button" className={styles.imageThumb} onClick={() => url && onOpen(url)} aria-label={`Xem ảnh ${attachment.fileName}`}>
      {url ? <img src={url} alt={attachment.fileName} loading="lazy" /> : null}
    </button>
  );
}

export function fileIcon(contentType: string) {
  if (contentType.includes('sheet') || contentType.includes('excel') || contentType === 'text/csv') return FileSpreadsheet;
  if (contentType.includes('zip') || contentType.includes('rar') || contentType.includes('7z')) return FileArchive;
  if (contentType.includes('pdf') || contentType.includes('word') || contentType.startsWith('text/')) return FileText;
  return FileIcon;
}

const toPreviewFile = (attachment: ChatAttachmentView): PreviewFile => ({
  id: attachment.id,
  fileName: attachment.fileName,
  contentType: attachment.contentType,
  sizeBytes: attachment.sizeBytes,
});

/** Bản xem trước tươi của tệp chat: ảnh, PDF, video, âm thanh mở inline; Word, Excel, văn bản được tải về trình duyệt để dựng. */
const resolveChatPreview = async (file: PreviewFile) => ({
  downloadUrl: await attachmentUrl(file.id),
  fileName: file.fileName,
  contentType: file.contentType,
});

/** Nút "Tải về" trong khung xem trước: xin URL buộc tải xuống rồi lưu thẳng về máy. */
const downloadChatFile = async (file: PreviewFile) => {
  downloadFromUrl(await attachmentUrl(file.id, true), file.fileName);
};

/**
 * Bấm vào tệp trong chat: loại xem được (PDF, Word, Excel, CSV, văn bản, video, âm thanh) mở khung xem trước ngay trong
 * trang, có nút Tải về; loại khác (zip, rar…) tải thẳng về máy. `siblings` là các tệp cùng tin để bấm mũi tên chuyển tệp.
 */
export function useChatFilePreview(): {
  readonly preview: ReactNode;
  readonly open: (attachment: ChatAttachmentView, siblings?: readonly ChatAttachmentView[]) => void;
} {
  const { preview, openPreview } = useFilePreview(resolveChatPreview, downloadChatFile);
  const open = useCallback(
    (attachment: ChatAttachmentView, siblings: readonly ChatAttachmentView[] = [attachment]) => {
      if (!previewKindOf(attachment.fileName, attachment.contentType)) {
        void downloadChatFile(toPreviewFile(attachment)).catch(() => undefined);
        return;
      }
      const list = siblings.filter((item) => item.id === attachment.id || previewKindOf(item.fileName, item.contentType));
      openPreview(list.map(toPreviewFile), attachment.id);
    },
    [openPreview],
  );
  return { preview, open };
}

/** Bấm vào tệp: PDF, video, âm thanh mở xem ngay trong tab mới (xem trước), mọi tệp khác tải thẳng về máy. */
export async function openFile(attachment: ChatAttachmentView): Promise<void> {
  const preview = attachment.contentType === 'application/pdf' || /^(video|audio)\//.test(attachment.contentType);
  const url = await attachmentUrl(attachment.id, !preview);
  if (preview) window.open(url, '_blank', 'noopener,noreferrer');
  else downloadFromUrl(url, attachment.fileName);
}

/** Đặt một ảnh đã gửi làm ảnh nhóm; lỗi thì ném ra (nơi gọi đã báo lỗi) để hộp xem ảnh không tự đóng. */
export type SetGroupAvatar = (attachment: ChatAttachmentView) => Promise<void>;

/**
 * Xem ảnh lớn (phủ cả màn hình). Ảnh trong nhóm có thêm "Đặt làm ảnh nhóm" (hỏi lại trước khi đặt); đặt xong thì đóng.
 */
export function ImageLightbox({
  url,
  attachment,
  onClose,
  onSetGroupAvatar,
}: {
  url: string;
  attachment: ChatAttachmentView;
  onClose: () => void;
  onSetGroupAvatar?: SetGroupAvatar;
}) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);
  const setAvatar = async () => {
    if (!onSetGroupAvatar) return;
    try {
      await onSetGroupAvatar(attachment);
      onClose();
    } catch {
      // Nơi gọi đã báo lỗi; giữ hộp xem ảnh để người dùng thử lại.
    }
  };
  // Gắn thẳng vào body: lớp phủ có backdrop-filter hay transform sẽ giam phần tử `position: fixed` trong nó.
  const view = (
    <div className={styles.lightbox} role="dialog" aria-label="Xem ảnh" onClick={onClose}>
      <div className={styles.lightboxBar} onClick={(event) => event.stopPropagation()}>
        {onSetGroupAvatar && attachment.isImage ? (
          <Popconfirm
            title="Đặt ảnh này làm ảnh nhóm?"
            description="Mọi thành viên trong nhóm sẽ thấy ảnh nhóm mới."
            okText="Đặt ảnh nhóm"
            okType="primary"
            placement="bottom-end"
            onConfirm={setAvatar}
          >
            <button type="button" className={styles.lightboxAction}>
              <ImageUp aria-hidden="true" /> Đặt làm ảnh nhóm
            </button>
          </Popconfirm>
        ) : null}
        <button type="button" className={`${styles.iconButton} ${styles.lightboxClose}`} aria-label="Đóng" onClick={onClose}>
          <X aria-hidden="true" />
        </button>
      </div>
      <img src={url} alt={attachment.fileName} onClick={(event) => event.stopPropagation()} />
    </div>
  );
  return typeof document === 'undefined' ? view : createPortal(view, document.body);
}

/** Ảnh hiện thành lưới xem nhanh (bấm để phóng to), tệp khác là thẻ có tên và dung lượng (bấm để mở/tải). */
export function MessageAttachments({
  attachments,
  onSetGroupAvatar,
}: {
  attachments: readonly ChatAttachmentView[];
  /** Chỉ truyền với ảnh trong nhóm: hiện "Đặt làm ảnh nhóm" khi xem ảnh lớn. */
  onSetGroupAvatar?: SetGroupAvatar;
}) {
  const [preview, setPreview] = useState<{ url: string; attachment: ChatAttachmentView } | null>(null);
  const { preview: filePreview, open: openFilePreview } = useChatFilePreview();
  const images = attachments.filter((attachment) => attachment.isImage);
  const files = attachments.filter((attachment) => !attachment.isImage);
  if (attachments.length === 0) return null;
  return (
    <>
      {images.length > 0 ? (
        <div className={images.length === 1 ? `${styles.images} ${styles.imagesSingle}` : styles.images}>
          {images.map((attachment) => (
            <ImageThumb key={attachment.id} attachment={attachment} onOpen={(url) => setPreview({ url, attachment })} />
          ))}
        </div>
      ) : null}
      {files.length > 0 ? (
        <div className={styles.files}>
          {files.map((attachment) => {
            const Icon = fileIcon(attachment.contentType);
            return (
              <button
                key={attachment.id}
                type="button"
                className={styles.fileChip}
                onClick={() => openFilePreview(attachment, files)}
                title={attachment.fileName}
                aria-label={`Mở ${attachment.fileName}`}
              >
                <span className={styles.fileIcon} aria-hidden="true">
                  <Icon />
                </span>
                <span className={styles.fileText}>
                  <span className={styles.fileName}>{attachment.fileName}</span>
                  <span className={styles.fileSize}>{formatBytes(attachment.sizeBytes)}</span>
                </span>
              </button>
            );
          })}
        </div>
      ) : null}
      {preview ? (
        <ImageLightbox url={preview.url} attachment={preview.attachment} onClose={() => setPreview(null)} onSetGroupAvatar={onSetGroupAvatar} />
      ) : null}
      {filePreview}
    </>
  );
}
