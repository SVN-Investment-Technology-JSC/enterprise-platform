'use client';

import { ChevronLeft, ChevronRight, Download, ExternalLink, FileText, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import buttons from '../sales.module.scss';
import styles from './kit.module.scss';
import { useLayer } from './layers';

export interface PreviewFile {
  readonly id: string;
  readonly name: string;
  readonly contentType?: string | null;
  /** Dung lượng (byte), để hiện cạnh tên. */
  readonly size?: number | null;
  /** Lấy đường dẫn tải có hạn (presigned). Gọi mỗi lần mở tệp vì đường dẫn hết hạn sau vài phút. */
  readonly resolveUrl: () => Promise<string>;
}

export type PreviewKind = 'image' | 'pdf' | 'text' | 'video' | 'audio' | 'other';

/** Loại xem trước theo kiểu nội dung, rồi theo đuôi tệp khi kiểu nội dung trống hoặc chung chung. */
export function previewKind(name: string, contentType?: string | null): PreviewKind {
  const type = (contentType ?? '').toLowerCase();
  const ext = name.toLowerCase().split('.').pop() ?? '';
  if (type.startsWith('image/') || ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg'].includes(ext)) return 'image';
  if (type === 'application/pdf' || ext === 'pdf') return 'pdf';
  if (type.startsWith('video/') || ['mp4', 'webm', 'mov'].includes(ext)) return 'video';
  if (type.startsWith('audio/') || ['mp3', 'wav', 'm4a', 'ogg'].includes(ext)) return 'audio';
  if (type.startsWith('text/') || ['txt', 'csv', 'json', 'xml', 'log', 'md'].includes(ext)) return 'text';
  return 'other';
}

export function formatFileSize(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toLocaleString('vi-VN', { maximumFractionDigits: 1 })} KB`;
  return `${(bytes / 1024 / 1024).toLocaleString('vi-VN', { maximumFractionDigits: 1 })} MB`;
}

/**
 * Xem trước tệp toàn màn hình: ảnh, PDF, văn bản, video, âm thanh xem ngay; tệp Office và loại khác có nút tải về.
 * Nhiều tệp thì chuyển bằng mũi tên trên màn hoặc phím ← →; Esc đóng.
 */
export function FilePreview({ files, index, onIndexChange, onClose }: { files: readonly PreviewFile[]; index: number; onIndexChange: (index: number) => void; onClose: () => void }) {
  const file = files[index];
  const [url, setUrl] = useState<string>();
  const [error, setError] = useState<string>();
  const [mounted, setMounted] = useState(false);
  const isTopLayer = useLayer();
  useEffect(() => setMounted(true), []);

  useEffect(() => {
    if (!file) return undefined;
    let alive = true;
    setUrl(undefined);
    setError(undefined);
    file
      .resolveUrl()
      .then((next) => alive && setUrl(next))
      .catch(() => alive && setError('Không lấy được đường dẫn tệp. Thử lại sau.'));
    return () => {
      alive = false;
    };
  }, [file]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!isTopLayer()) return;
      if (event.key === 'Escape') onClose();
      else if (event.key === 'ArrowLeft' && index > 0) onIndexChange(index - 1);
      else if (event.key === 'ArrowRight' && index < files.length - 1) onIndexChange(index + 1);
    };
    window.addEventListener('keydown', onKey);
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = previous;
    };
  }, [index, files.length, onClose, onIndexChange, isTopLayer]);

  if (!mounted || !file) return null;
  const kind = previewKind(file.name, file.contentType);

  return createPortal(
    <div className={styles.preview} role="dialog" aria-modal="true" aria-label={`Xem trước ${file.name}`}>
      <div className={styles.previewBar}>
        <FileText size={18} aria-hidden />
        <span className={styles.previewName} title={file.name}>
          {file.name}
        </span>
        <span className={styles.previewMeta}>
          {[formatFileSize(file.size), files.length > 1 ? `${index + 1} / ${files.length}` : ''].filter(Boolean).join(' · ')}
        </span>
        {url ? (
          <>
            <a className={styles.previewButton} href={url} target="_blank" rel="noreferrer">
              <ExternalLink size={15} /> Mở tab mới
            </a>
            <a className={styles.previewButton} href={url} download={file.name}>
              <Download size={15} /> Tải về
            </a>
          </>
        ) : null}
        <button type="button" className={styles.previewButton} aria-label="Đóng xem trước" onClick={onClose}>
          <X size={18} />
        </button>
      </div>
      <div
        className={styles.previewStage}
        onMouseDown={(event) => {
          if (event.target === event.currentTarget) onClose();
        }}
      >
        {error ? (
          <div className={styles.previewFallback} role="alert">
            {error}
          </div>
        ) : !url ? (
          <div className={styles.previewFallback}>Đang mở tệp…</div>
        ) : kind === 'image' ? (
          <img className={styles.previewImage} src={url} alt={file.name} />
        ) : kind === 'pdf' || kind === 'text' ? (
          <iframe className={styles.previewFrame} src={url} title={file.name} />
        ) : kind === 'video' ? (
          <video className={styles.previewImage} src={url} controls />
        ) : kind === 'audio' ? (
          <audio src={url} controls />
        ) : (
          <div className={styles.previewFallback}>
            <FileText size={36} aria-hidden />
            <strong>Chưa xem trước được loại tệp này</strong>
            <span>Tải về để mở bằng phần mềm trên máy (Word, Excel...).</span>
            <a className={buttons.buttonPrimary} href={url} download={file.name}>
              <Download size={15} /> Tải về {file.name}
            </a>
          </div>
        )}
        {files.length > 1 ? (
          <>
            <button type="button" className={`${styles.previewNav} ${styles.previewPrev}`} aria-label="Tệp trước" disabled={index === 0} onClick={() => onIndexChange(index - 1)}>
              <ChevronLeft size={22} />
            </button>
            <button
              type="button"
              className={`${styles.previewNav} ${styles.previewNext}`}
              aria-label="Tệp sau"
              disabled={index >= files.length - 1}
              onClick={() => onIndexChange(index + 1)}
            >
              <ChevronRight size={22} />
            </button>
          </>
        ) : null}
      </div>
    </div>,
    document.body,
  );
}
