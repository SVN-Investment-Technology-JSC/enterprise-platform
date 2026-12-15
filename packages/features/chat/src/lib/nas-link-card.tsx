'use client';

import { File, Folder, Lock } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import styles from './chat.module.scss';
import { nasTrail, previewNasLink, type NasLinkPreview, type NasLinkTarget } from './nas-link';

type State = { readonly kind: 'loading' } | { readonly kind: 'failed' } | { readonly kind: 'done'; readonly preview: NasLinkPreview };

/** Bấm vào là mở đúng tệp, thư mục của liên kết (trang Kho NAS kiểm quyền; trợ lý Windows mở trong cửa sổ của app). */
export function NasLinkCard({ href, target }: { readonly href: string; readonly target: NasLinkTarget }) {
  const ref = useRef<HTMLAnchorElement>(null);
  const [visible, setVisible] = useState(typeof IntersectionObserver === 'undefined');
  const [state, setState] = useState<State>({ kind: 'loading' });

  // Chỉ hỏi khi thẻ hiện ra trên màn hình: cuộn qua danh sách tin dài không hỏi hàng loạt.
  useEffect(() => {
    if (visible || !ref.current || typeof IntersectionObserver === 'undefined') return undefined;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setVisible(true);
        observer.disconnect();
      }
    });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [visible]);

  useEffect(() => {
    if (!visible) return undefined;
    let cancelled = false;
    void previewNasLink(target).then((preview) => {
      if (!cancelled) setState(preview ? { kind: 'done', preview } : { kind: 'failed' });
    });
    return () => {
      cancelled = true;
    };
  }, [visible, target]);

  // Máy chủ không trả lời được: chỉ là một liên kết thường (không đoán "không có quyền").
  if (state.kind === 'failed') {
    return (
      <a ref={ref} className={styles.messageLink} href={href} target="_blank" rel="noopener noreferrer">
        {href}
      </a>
    );
  }

  const preview = state.kind === 'done' ? state.preview : undefined;
  const lastSegment = target.path ? (target.path.split('/').pop() as string) : '';
  let title = 'Liên kết Kho NAS';
  let detail = state.kind === 'loading' ? 'Đang kiểm tra…' : '';
  let icon = <Folder size={16} aria-hidden="true" />;
  let tone: 'ok' | 'denied' | 'warn' | 'loading' = state.kind === 'loading' ? 'loading' : 'ok';

  if (preview?.status === 'ok') {
    title = preview.name ?? lastSegment ?? 'Kho NAS';
    // Thư mục: đường dẫn tới chính nó; tệp: thư mục chứa nó.
    const folder = preview.isDir ? (preview.folderPath ?? '').split('/').slice(0, -1).join('/') : (preview.folderPath ?? '');
    detail = nasTrail(preview.shareLabel ?? target.share, folder);
    icon = preview.isDir ? <Folder size={16} aria-hidden="true" /> : <File size={16} aria-hidden="true" />;
  } else if (preview?.status === 'no_access') {
    // Không lộ tên, loại, vị trí: chỉ báo không có quyền.
    title = 'Liên kết Kho NAS (không có quyền xem)';
    icon = <Lock size={16} aria-hidden="true" />;
    tone = 'denied';
  } else if (preview?.status === 'missing') {
    title = lastSegment || 'Liên kết Kho NAS';
    detail = 'Không còn ở vị trí cũ';
    tone = 'warn';
  } else if (preview) {
    detail = preview.message ?? '';
    tone = 'warn';
  }

  return (
    <a
      ref={ref}
      className={styles.nasLinkCard}
      data-tone={tone}
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      title={tone === 'denied' ? 'Liên kết Kho NAS' : href}
    >
      <span className={styles.nasLinkIcon}>{icon}</span>
      <span className={styles.nasLinkText}>
        <strong>{title}</strong>
        {detail ? <small>{detail}</small> : null}
      </span>
    </a>
  );
}
