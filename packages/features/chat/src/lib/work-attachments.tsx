'use client';

import type { ChatAttachmentView } from '@enterprise-platform/contracts-chat';
import { Download, Eye } from 'lucide-react';
import { useEffect, useState } from 'react';
import { fileIcon, ImageLightbox } from './attachments';
import { formatBytes } from './chat-model';
import styles from './chat.module.scss';
import {
  UNKNOWN_WORK_ATTACHMENT,
  canPreviewInBrowser,
  workAttachmentInfo,
  workAttachmentUrl,
  type WorkAttachmentInfo,
} from './work-chat-attachments';

/** Thông tin một tài liệu đính kèm; `undefined` trong lúc đang hỏi máy chủ. */
function useWorkAttachment(id: string): WorkAttachmentInfo | undefined {
  const [info, setInfo] = useState<WorkAttachmentInfo | undefined>();
  useEffect(() => {
    let active = true;
    workAttachmentInfo(id)
      .then((value) => active && setInfo(value))
      .catch(() => active && setInfo({ id, fileName: UNKNOWN_WORK_ATTACHMENT, contentType: '', isImage: false, unavailable: true }));
    return () => {
      active = false;
    };
  }, [id]);
  return info;
}

function useImageUrl(info: WorkAttachmentInfo | undefined): string | undefined {
  const [url, setUrl] = useState<string | undefined>();
  const id = info && info.isImage && !info.unavailable ? info.id : undefined;
  useEffect(() => {
    if (!id) return;
    let active = true;
    workAttachmentUrl(id, 'preview')
      .then((value) => active && setUrl(value))
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [id]);
  return url;
}

const viewOf = (info: WorkAttachmentInfo): ChatAttachmentView => ({
  id: info.id,
  fileName: info.fileName,
  contentType: info.contentType,
  sizeBytes: info.sizeBytes ?? 0,
  isImage: info.isImage,
});

async function openIn(info: WorkAttachmentInfo, mode: 'preview' | 'download'): Promise<void> {
  const url = await workAttachmentUrl(info.id, mode);
  window.open(url, '_blank', 'noopener,noreferrer');
}

function ImageThumb({ info, onOpen }: { info: WorkAttachmentInfo; onOpen: (url: string) => void }) {
  const url = useImageUrl(info);
  return (
    <button type="button" className={styles.imageThumb} onClick={() => url && onOpen(url)} aria-label={`Xem ảnh ${info.fileName}`}>
      {url ? <img src={url} alt={info.fileName} loading="lazy" /> : null}
    </button>
  );
}

function FileCard({ info }: { info: WorkAttachmentInfo }) {
  const [failed, setFailed] = useState(false);
  const Icon = fileIcon(info.contentType);
  const open = (mode: 'preview' | 'download') => {
    setFailed(false);
    openIn(info, mode).catch(() => setFailed(true));
  };
  if (info.unavailable) {
    return (
      <div className={styles.fileChip} title="Tài liệu đã bị xoá hoặc bạn không còn quyền xem">
        <Icon aria-hidden="true" />
        <span style={{ minWidth: 0 }}>
          <span className={styles.fileName}>{info.fileName}</span>
          <br />
          <span className={styles.fileSize}>Không còn truy cập được</span>
        </span>
      </div>
    );
  }
  const previewable = canPreviewInBrowser(info.contentType);
  return (
    <div className={styles.fileChip} style={{ cursor: 'default' }}>
      <Icon aria-hidden="true" />
      <span style={{ minWidth: 0, flex: 1 }}>
        <span className={styles.fileName} title={info.fileName}>
          {info.fileName}
        </span>
        <br />
        <span className={failed ? `${styles.fileSize} ${styles.pendingError}` : styles.fileSize} role={failed ? 'alert' : undefined}>
          {failed ? 'Không mở được tệp, thử lại.' : info.sizeBytes ? formatBytes(info.sizeBytes) : ''}
        </span>
      </span>
      {previewable ? (
        <button type="button" className={styles.iconButton} aria-label={`Xem ${info.fileName}`} title="Xem tệp" onClick={() => open('preview')}>
          <Eye aria-hidden="true" />
        </button>
      ) : null}
      <button type="button" className={styles.iconButton} aria-label={`Tải ${info.fileName}`} title="Tải về" onClick={() => open('download')}>
        <Download aria-hidden="true" />
      </button>
    </div>
  );
}

/**
 * Tệp đính kèm của một tin công việc: ảnh thành lưới xem nhanh (bấm để phóng to), tệp khác là thẻ có tên, dung lượng,
 * nút xem (PDF, văn bản, ảnh mở ngay trong trình duyệt) và nút tải về. Tài liệu đã bị xoá hiện nhãn mờ thay vì lỗi.
 */
export function WorkMessageAttachments({ documentIds }: { documentIds: readonly string[] }) {
  if (documentIds.length === 0) return null;
  return (
    <div data-testid="work-attachments">
      {documentIds.map((id) => (
        <WorkAttachment key={id} id={id} />
      ))}
    </div>
  );
}

function WorkAttachment({ id }: { id: string }) {
  const info = useWorkAttachment(id);
  const [preview, setPreview] = useState<string | null>(null);
  if (!info) {
    return (
      <div className={styles.files}>
        <div className={styles.fileChip} aria-busy="true">
          <span className={styles.fileSize}>Đang tải tệp…</span>
        </div>
      </div>
    );
  }
  if (info.isImage && !info.unavailable) {
    return (
      <div className={`${styles.images} ${styles.imagesSingle}`}>
        <ImageThumb info={info} onOpen={setPreview} />
        {preview ? <ImageLightbox url={preview} attachment={viewOf(info)} onClose={() => setPreview(null)} /> : null}
      </div>
    );
  }
  return (
    <div className={styles.files}>
      <FileCard info={info} />
    </div>
  );
}
