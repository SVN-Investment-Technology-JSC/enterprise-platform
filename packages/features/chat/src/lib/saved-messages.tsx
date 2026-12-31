'use client';

import { CHAT_COMPANY_TITLE, type ChatSavedMessage } from '@enterprise-platform/contracts-chat';
import { useCallback, useEffect, useState } from 'react';
import { chatApi } from './chat-api';
import { shortTime, type NameOf } from './chat-model';
import { Shell } from './conversation-dialogs';
import { messageExcerpt } from './message-action-menu';
import styles from './message-action-menu.module.scss';

/** Một dòng của "Tin nhắn đã lưu" (mọi khung chat dựng về dạng này). */
export interface SavedMessageRow {
  readonly messageId: string;
  readonly conversationId: string;
  readonly conversationTitle: string;
  readonly senderName: string;
  readonly createdAt: string;
  readonly excerpt: string;
}

export interface SavedMessageRowsPage {
  readonly rows: readonly SavedMessageRow[];
  /** Mốc lấy trang kế; null là hết. */
  readonly next: string | null;
}

/**
 * Danh sách "Tin nhắn đã lưu" dùng chung (chat nội bộ, chat khách hai phía): mới lưu trước, kèm hội thoại, người gửi, giờ; "Xem trong cuộc trò chuyện" mở
 * đúng hội thoại và cuộn tới tin; "Bỏ lưu". Có `scope` (mở từ trong một hội thoại) thì có thêm bộ lọc "Cuộc này" / "Tất cả".
 */
export function SavedMessagesList({
  load,
  unsave,
  onOpen,
  scope,
}: {
  readonly load: (conversationId: string | undefined, before: string | undefined) => Promise<SavedMessageRowsPage>;
  readonly unsave: (messageId: string) => Promise<unknown>;
  readonly onOpen: (conversationId: string, messageId: string) => void;
  readonly scope?: { readonly conversationId: string; readonly conversationTitle?: string };
}) {
  const [onlyThis, setOnlyThis] = useState(Boolean(scope));
  const [rows, setRows] = useState<readonly SavedMessageRow[]>();
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const filter = onlyThis ? scope?.conversationId : undefined;
  const fetchPage = useCallback(
    async (before?: string) => {
      setBusy(true);
      try {
        const page = await load(filter, before);
        setRows((current) => (before ? [...(current ?? []), ...page.rows] : page.rows));
        setNext(page.next);
        setError(undefined);
      } catch (cause) {
        setError(cause instanceof Error && cause.message ? cause.message : 'Không tải được tin nhắn đã lưu.');
      } finally {
        setBusy(false);
      }
    },
    [filter, load],
  );
  useEffect(() => {
    setRows(undefined);
    void fetchPage();
  }, [fetchPage]);
  const remove = async (row: SavedMessageRow) => {
    try {
      await unsave(row.messageId);
      setRows((current) => current?.filter((item) => item.messageId !== row.messageId));
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message : 'Không bỏ lưu được.');
    }
  };
  return (
    <div className={styles.saved} data-saved-messages="">
      {scope ? (
        <div className={styles.savedScope} role="tablist" aria-label="Phạm vi">
          <button type="button" role="tab" aria-selected={onlyThis} className={styles.savedChip} onClick={() => setOnlyThis(true)}>
            {scope.conversationTitle ? `Cuộc này: ${scope.conversationTitle}` : 'Cuộc này'}
          </button>
          <button type="button" role="tab" aria-selected={!onlyThis} className={styles.savedChip} onClick={() => setOnlyThis(false)}>
            Tất cả
          </button>
        </div>
      ) : null}
      {error ? (
        <p className={styles.savedError} role="alert">
          {error}
        </p>
      ) : null}
      {!rows && !error ? <p className={styles.savedMuted}>Đang tải…</p> : null}
      {rows && rows.length === 0 ? <p className={styles.savedMuted}>Chưa có tin nhắn đã lưu.</p> : null}
      <div className={styles.savedList}>
        {(rows ?? []).map((row) => (
          <article key={row.messageId} className={styles.savedCard} aria-label={`Tin đã lưu của ${row.senderName}`}>
            <div className={styles.savedHead}>
              <b>{row.conversationTitle}</b>
              <span>
                · {row.senderName} · {shortTime(row.createdAt)}
              </span>
            </div>
            <div className={styles.savedBody}>{row.excerpt}</div>
            <div className={styles.savedActions}>
              <button type="button" className={styles.savedButton} onClick={() => void remove(row)}>
                Bỏ lưu
              </button>
              <button type="button" className={`${styles.savedButton} ${styles.savedPrimary}`} onClick={() => onOpen(row.conversationId, row.messageId)}>
                Xem trong cuộc trò chuyện
              </button>
            </div>
          </article>
        ))}
      </div>
      {next ? (
        <button type="button" className={styles.savedButton} disabled={busy} onClick={() => void fetchPage(next)}>
          {busy ? 'Đang tải…' : 'Xem thêm'}
        </button>
      ) : null}
    </div>
  );
}

/** Một tin đã lưu của chat nội bộ thành dòng của danh sách (1-1: tên người kia; nhóm/cuộc chung: tên cuộc). */
export function chatSavedRow(item: ChatSavedMessage, me: string, nameOf: NameOf): SavedMessageRow {
  const title = item.conversationTitle ?? (item.peerUserId ? nameOf(item.peerUserId) : CHAT_COMPANY_TITLE);
  return {
    messageId: item.message.id,
    conversationId: item.conversationId,
    conversationTitle: title,
    senderName: item.message.senderId.toLowerCase() === me.toLowerCase() ? 'Bạn' : nameOf(item.message.senderId),
    createdAt: item.message.createdAt,
    excerpt: messageExcerpt(item.message),
  };
}

/** Hộp "Tin nhắn đã lưu" của chat nội bộ (mục ở menu "⋯" đầu danh sách chat): bấm một tin là mở đúng hội thoại, cuộn tới tin. */
export function ChatSavedMessagesDialog({ me, nameOf, onOpen, onClose }: { readonly me: string; readonly nameOf: NameOf; readonly onOpen: (conversationId: string, messageId: string) => void; readonly onClose: () => void }) {
  const load = useCallback(
    async (conversationId: string | undefined, before: string | undefined): Promise<SavedMessageRowsPage> => {
      const page = await chatApi.savedMessages({ ...(conversationId ? { conversationId } : {}), ...(before ? { before } : {}) });
      return { rows: page.items.map((item) => chatSavedRow(item, me, nameOf)), next: page.hasMore ? page.nextBefore : null };
    },
    [me, nameOf],
  );
  return (
    <Shell labelId="chat-saved-messages" title="Tin nhắn đã lưu" onClose={onClose} resizeKey="saved-messages">
      <div style={{ padding: '0 16px 16px', overflowY: 'auto', minHeight: 0 }}>
        <SavedMessagesList
          load={load}
          unsave={(messageId) => chatApi.saveMessage(messageId, false)}
          onOpen={(conversationId, messageId) => {
            onClose();
            onOpen(conversationId, messageId);
          }}
        />
      </div>
    </Shell>
  );
}
