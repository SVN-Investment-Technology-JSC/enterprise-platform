'use client';

import type { ChatAttachmentView } from '@enterprise-platform/contracts-chat';
import { Download, Eye, ExternalLink } from 'lucide-react';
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

import { downloadFromUrl } from '@enterprise-platform/shared-ui';
/** Thông tin các tài liệu đính kèm của một tin (cùng thứ tự); phần tử `undefined` là đang hỏi máy chủ. */
function useWorkAttachments(ids: readonly string[]): readonly (WorkAttachmentInfo | undefined)[] {
  const [infos, setInfos] = useState<ReadonlyMap<string, WorkAttachmentInfo>>(new Map());
  const key = ids.join('|');
  useEffect(() => {
    let active = true;
    for (const id of ids) {
      workAttachmentInfo(id)
        .then((value) => active && setInfos((current) => new Map(current).set(id, value)))
        .catch(
          () =>
            active &&
            setInfos((current) =>
              new Map(current).set(id, { id, fileName: UNKNOWN_WORK_ATTACHMENT, contentType: '', isImage: false, unavailable: true }),
            ),
        );
    }
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- chỉ chạy lại khi danh sách id đổi (so theo chuỗi `key`)
  }, [key]);
  return ids.map((id) => infos.get(id));
}

/** Loại tệp Office (Word, Excel, PowerPoint): trình duyệt không xem trực tiếp được, mở bản xem trước của trang Tài liệu. */
export function isOfficeDocument(contentType: string): boolean {
  return /msword|ms-excel|ms-powerpoint|officedocument/i.test(contentType);
}

/** Liên kết mở tài liệu trong trang Tài liệu của Workspace (có xem trước Word/Excel/PowerPoint), ở tab mới. */
export function workDocumentHref(id: string): string {
  return `/modules/workspace#documents/${encodeURIComponent(id)}`;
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
  if (mode === 'download') downloadFromUrl(url, info.fileName);
  else window.open(url, '_blank', 'noopener,noreferrer');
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
  const office = isOfficeDocument(info.contentType);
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
      {office ? (
        <a
          className={styles.iconButton}
          href={workDocumentHref(info.id)}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`Xem ${info.fileName} trong Tài liệu`}
          title="Xem trước trong trang Tài liệu (tab mới)"
        >
          <ExternalLink aria-hidden="true" />
        </a>
      ) : null}
      <button type="button" className={styles.iconButton} aria-label={`Tải ${info.fileName}`} title="Tải về" onClick={() => open('download')}>
        <Download aria-hidden="true" />
      </button>
    </div>
  );
}

/**
 * Tệp đính kèm của một tin công việc, bố cục giống chat nội bộ: ảnh gom thành lưới xem nhanh (bấm để phóng to; một ảnh thì hiện
 * lớn), tệp khác là thẻ có tên, dung lượng, nút xem (PDF, văn bản, ảnh mở ngay trong trình duyệt; Word, Excel, PowerPoint mở
 * bản xem trước của trang Tài liệu) và nút tải về. Tài liệu đã bị xoá hiện nhãn mờ thay vì lỗi.
 */
export function WorkMessageAttachments({ documentIds }: { documentIds: readonly string[] }) {
  const infos = useWorkAttachments(documentIds);
  const [preview, setPreview] = useState<{ url: string; info: WorkAttachmentInfo } | null>(null);
  if (documentIds.length === 0) return null;
  const images = infos.filter((info): info is WorkAttachmentInfo => Boolean(info && info.isImage && !info.unavailable));
  const files = infos.filter((info): info is WorkAttachmentInfo => Boolean(info && !(info.isImage && !info.unavailable)));
  const loading = infos.filter((info) => !info).length;
  return (
    <div data-testid="work-attachments">
      {images.length > 0 ? (
        <div className={images.length === 1 ? `${styles.images} ${styles.imagesSingle}` : styles.images}>
          {images.map((info) => (
            <ImageThumb key={info.id} info={info} onOpen={(url) => setPreview({ url, info })} />
          ))}
        </div>
      ) : null}
      {files.length > 0 || loading > 0 ? (
        <div className={styles.files}>
          {files.map((info) => (
            <FileCard key={info.id} info={info} />
          ))}
          {Array.from({ length: loading }, (_, index) => (
            <div key={`loading-${index}`} className={styles.fileChip} aria-busy="true">
              <span className={styles.fileSize}>Đang tải tệp…</span>
            </div>
          ))}
        </div>
      ) : null}
      {preview ? <ImageLightbox url={preview.url} attachment={viewOf(preview.info)} onClose={() => setPreview(null)} /> : null}
    </div>
  );
}
