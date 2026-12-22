'use client';

import { ImageLightbox } from '@enterprise-platform/feature-chat';
import { Paperclip } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { ConnectBackend } from './connect-api';
import styles from './connect.module.css';

/** Tải tệp Connect về máy (URL ký có hạn): tải thành blob để giữ đúng tên tệp; lỗi CORS/mạng thì mở tab mới. */
export async function downloadConnectFile(backend: ConnectBackend, id: string, name: string): Promise<void> {
  const { url } = await backend.attachmentUrl(id);
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error(String(response.status));
    const href = URL.createObjectURL(await response.blob());
    const link = document.createElement('a');
    link.href = href;
    link.download = name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(href), 30_000);
  } catch {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}

/** Tệp đính kèm trong tin: ảnh hiện ngay và bấm vào để xem lớn bằng màn xem ảnh của chat nội bộ (vừa khung, phóng −/+), âm thanh/video có trình phát, còn lại là nút mở (URL ký có hạn). */
export function Attachment({ backend, id, name, isImage, contentType = '' }: { backend: ConnectBackend; id: string; name: string; isImage: boolean; contentType?: string }) {
  const [url, setUrl] = useState<string>();
  const [open, setOpen] = useState(false);
  const playable = contentType.startsWith('audio/') || contentType.startsWith('video/');
  useEffect(() => {
    if (!isImage && !playable) return;
    let live = true;
    backend.attachmentUrl(id).then((value) => live && setUrl(value.url)).catch(() => undefined);
    return () => {
      live = false;
    };
  }, [backend, id, isImage, playable]);
  if (playable) {
    if (!url) return <span className={styles.muted}>{name}</span>;
    return contentType.startsWith('audio/') ? <audio controls src={url} preload="none" aria-label={name} /> : <video controls src={url} preload="metadata" className={styles.img} aria-label={name} />;
  }
  if (isImage) {
    if (!url) return <span className={styles.muted}>{name}</span>;
    return (
      <>
        <button type="button" className={styles.imgButton} onClick={() => setOpen(true)} aria-label={`Xem ảnh ${name}`} title="Bấm để xem ảnh lớn">
          <img className={styles.img} src={url} alt={name} loading="lazy" />
        </button>
        {open ? (
          <ImageLightbox
            url={url}
            attachment={{ id, fileName: name, contentType: contentType || 'image/*', sizeBytes: 0, isImage: true }}
            download={() => downloadConnectFile(backend, id, name)}
            onClose={() => setOpen(false)}
          />
        ) : null}
      </>
    );
  }
  return (
    <button type="button" className={styles.btn} onClick={() => void backend.attachmentUrl(id).then((value) => window.open(value.url, '_blank', 'noopener,noreferrer'))}>
      <Paperclip size={14} /> {name}
    </button>
  );
}
