'use client';

import { CONNECT_MODERATED_TEXT, type ConnectMessageView, type ConnectSavedMessage } from '@enterprise-platform/contracts-connect';
import { Star } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { messageActionsApi, type MessageActionsApi } from './message-actions-api';
import mx from './message-actions.module.css';
import { shortTime } from './ui-parts';
import ui from './ui.module.css';

/** Chữ ngắn của một tin đã lưu/kết quả tìm (tin chỉ có tệp, thẻ nghiệp vụ, nhãn dán...). */
export function messageExcerpt(message: Pick<ConnectMessageView, 'body' | 'attachments' | 'sticker' | 'kind' | 'isDeleted'> & { moderated?: boolean } & { erpCard?: { code?: string; title?: string } | null }): string {
  if (message.isDeleted) return message.moderated ? CONNECT_MODERATED_TEXT : 'Tin nhắn đã bị thu hồi';
  if ((message.kind as string) === 'erp_card' && message.erpCard) return `${message.erpCard.code ?? ''} ${message.erpCard.title ?? ''}`.trim() || 'Thẻ nghiệp vụ';
  if (message.sticker) return '[Nhãn dán]';
  if (message.body) return message.body;
  if (message.attachments.length > 0) return message.attachments.length === 1 ? message.attachments[0].fileName : `${message.attachments.length} tệp đính kèm`;
  return '';
}

/**
 * Màn "Tin nhắn đã lưu" (cả hai phía): mới lưu trước, kèm hội thoại và người gửi; "Xem trong cuộc trò chuyện" mở đúng hội thoại và cuộn tới tin; "Bỏ lưu".
 * `conversationId` + `conversationTitle`: có thêm bộ lọc "Cuộc này" (mở từ trong một hội thoại).
 */
export function SavedMessagesList({ kind, meId, conversationId, conversationTitle, onOpen, api: injected }: {
  kind: 'customer' | 'staff';
  meId: string;
  conversationId?: string;
  conversationTitle?: string;
  onOpen: (conversationId: string, messageId: string) => void;
  api?: MessageActionsApi;
}) {
  const api = useMemo(() => injected ?? messageActionsApi(kind), [injected, kind]);
  const [scope, setScope] = useState<'all' | 'this'>(conversationId ? 'this' : 'all');
  const [items, setItems] = useState<readonly ConnectSavedMessage[]>();
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const filter = scope === 'this' ? conversationId : undefined;
  const load = useCallback(
    async (before?: string | null) => {
      setBusy(true);
      try {
        const page = await api.saved({ conversationId: filter, before: before ?? undefined });
        setItems((current) => (before ? [...(current ?? []), ...page.items] : page.items));
        setNext(page.hasMore ? page.nextBefore : null);
        setError(undefined);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'Không tải được tin nhắn đã lưu.');
      } finally {
        setBusy(false);
      }
    },
    [api, filter],
  );
  useEffect(() => {
    setItems(undefined);
    void load();
  }, [load]);
  const unsave = async (item: ConnectSavedMessage) => {
    try {
      await api.save(item.message.id, false);
      setItems((current) => current?.filter((x) => x.message.id !== item.message.id));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không bỏ lưu được.');
    }
  };
  return (
    <div className={ui.stack} data-saved-messages="">
      {conversationId ? (
        <div className={ui.chips} role="tablist" aria-label="Phạm vi" style={{ padding: 0 }}>
          <button type="button" role="tab" aria-selected={scope === 'this'} className={ui.chip} onClick={() => setScope('this')}>{conversationTitle ? `Cuộc này: ${conversationTitle}` : 'Cuộc này'}</button>
          <button type="button" role="tab" aria-selected={scope === 'all'} className={ui.chip} onClick={() => setScope('all')}>Tất cả</button>
        </div>
      ) : null}
      {error ? <p className={ui.err} role="alert">{error}</p> : null}
      {!items && !error ? <p className={ui.muted}>Đang tải…</p> : null}
      {items && items.length === 0 ? (
        <div className={ui.empty}>
          <span>Chưa có tin nhắn đã lưu.</span>
          <span style={{ fontSize: 12.5 }}>Nhấn giữ (hoặc bấm chuột phải) một tin rồi chọn <Star size={14} aria-label="ngôi sao" style={{ verticalAlign: 'middle' }} /> Lưu tin nhắn.</span>
        </div>
      ) : null}
      <div className={mx.list}>
        {(items ?? []).map((item) => {
          const sender = item.message.senderId.toLowerCase() === meId.toLowerCase() ? 'Bạn' : item.message.senderName || 'Người dùng';
          return (
            <article key={item.message.id} className={mx.card} aria-label={`Tin đã lưu của ${sender}`}>
              <div className={mx.cardHead}>
                <b>{item.conversation.title}</b>
                <span>· {sender} · {shortTime(item.message.createdAt)}</span>
              </div>
              <div className={mx.cardBody}>{messageExcerpt(item.message)}</div>
              <div className={mx.cardActions}>
                <button type="button" className={`${ui.btn} ${ui.sm}`} onClick={() => void unsave(item)}>Bỏ lưu</button>
                <button type="button" className={`${ui.btn} ${ui.sm} ${ui.primary}`} onClick={() => onOpen(item.conversation.id, item.message.id)}>Xem trong cuộc trò chuyện</button>
              </div>
            </article>
          );
        })}
      </div>
      {next ? <button type="button" className={`${ui.btn} ${ui.sm}`} disabled={busy} onClick={() => void load(next)}>{busy ? 'Đang tải…' : 'Xem thêm'}</button> : null}
    </div>
  );
}
