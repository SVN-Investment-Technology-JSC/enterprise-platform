'use client';

import type { ChatSharedItem } from '@enterprise-platform/contracts-chat';
import { showOriginalMenuItem, type ShowOriginalMessage } from '@enterprise-platform/feature-chat';
import { useContextMenuSection } from '@enterprise-platform/shared-ui/context-menu';
import { useCallback, useEffect, useState, type MouseEvent as ReactMouseEvent } from 'react';
import type { ConnectBackend } from './connect-api';
import styles from './connect.module.css';
import { Attachment } from './attachment';

const TABS = [{ key: 'media', label: 'Ảnh/Video' }, { key: 'file', label: 'Tệp' }, { key: 'link', label: 'Liên kết' }] as const;

/** "Thông tin hội thoại": ảnh/video, tệp và liên kết đã chia sẻ trong hội thoại (cả khách và nhân viên). */
export function SharedPanel({ backend, conversationId, onShowMessage }: { backend: ConnectBackend; conversationId: string; onShowMessage?: ShowOriginalMessage }) {
  const menu = useContextMenuSection('Thao tác với mục đã chia sẻ');
  const itemMenu = (item: ChatSharedItem) =>
    onShowMessage
      ? (event: ReactMouseEvent<Element>) =>
          menu.onContextMenu(event, () => ({ id: 'connect-shared-item', items: [showOriginalMenuItem(() => onShowMessage(item.messageId, item.attachment?.id))] }))
      : undefined;
  const [kind, setKind] = useState<'media' | 'file' | 'link'>('media');
  const [items, setItems] = useState<ChatSharedItem[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<string>();
  const load = useCallback(async (before?: string) => {
    try {
      const page = await backend.shared(conversationId, kind, before);
      setItems((current) => (before ? [...current, ...page.items] : [...page.items]));
      setNext(page.nextBefore);
      setError(undefined);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không tải được.');
    }
  }, [backend, conversationId, kind]);
  useEffect(() => {
    setItems([]);
    void load();
  }, [load]);
  return (
    <div className={styles.pins} style={{ display: 'grid', gap: 6 }} aria-label="Thông tin hội thoại">
      <div className={styles.reactions} role="tablist">
        {TABS.map((tab) => <button key={tab.key} type="button" role="tab" aria-selected={kind === tab.key} className={styles.chip} style={kind === tab.key ? { borderColor: 'var(--c-brand)' } : undefined} onClick={() => setKind(tab.key)}>{tab.label}</button>)}
      </div>
      {error ? <span className={styles.err} role="alert">{error}</span> : null}
      {items.length === 0 && !error ? <span className={styles.muted}>Chưa có</span> : null}
      <div className={styles.attach}>
        {items.map((item) => item.kind === 'link'
          ? <a key={item.key} href={item.url ?? '#'} target="_blank" rel="noopener noreferrer" className={styles.tag} onContextMenu={itemMenu(item)}>{item.url}</a>
          : item.attachment ? (
            <span key={item.key} style={{ display: 'contents' }} onContextMenu={itemMenu(item)}>
              <Attachment backend={backend} id={item.attachment.id} name={item.attachment.fileName} isImage={item.attachment.isImage} contentType={item.attachment.contentType} messageId={item.messageId} {...(onShowMessage ? { onShowMessage } : {})} />
            </span>
          ) : null)}
      </div>
      {menu.element}
      {next ? <button type="button" className={styles.btn} onClick={() => void load(next)}>Xem thêm</button> : null}
    </div>
  );
}
