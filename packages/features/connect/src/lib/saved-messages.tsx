'use client';

import { CONNECT_MODERATED_TEXT, type ConnectMessageView, type ConnectSavedMessage } from '@enterprise-platform/contracts-connect';
import { removedMessageText, SavedMessagesList as SharedSavedMessagesList, type SavedMessageRow, type SavedMessageRowsPage } from '@enterprise-platform/feature-chat';
import { useCallback, useMemo } from 'react';
import { messageActionsApi, type MessageActionsApi } from './message-actions-api';

/** Chữ ngắn của một tin đã lưu/kết quả tìm (tin chỉ có tệp, thẻ nghiệp vụ, nhãn dán...). */
export function messageExcerpt(message: Pick<ConnectMessageView, 'body' | 'attachments' | 'sticker' | 'kind' | 'isDeleted'> & { moderated?: boolean } & { erpCard?: { code?: string; title?: string } | null }): string {
  if (message.isDeleted) return message.moderated ? CONNECT_MODERATED_TEXT : removedMessageText('recalled', false);
  if ((message.kind as string) === 'erp_card' && message.erpCard) return `${message.erpCard.code ?? ''} ${message.erpCard.title ?? ''}`.trim() || 'Thẻ nghiệp vụ';
  if (message.sticker) return '[Nhãn dán]';
  if (message.body) return message.body;
  if (message.attachments.length > 0) return message.attachments.length === 1 ? message.attachments[0].fileName : `${message.attachments.length} tệp đính kèm`;
  return '';
}

/** Một tin đã lưu của Connect thành dòng của danh sách dùng chung. */
function rowOf(item: ConnectSavedMessage, meId: string): SavedMessageRow {
  return {
    messageId: item.message.id,
    conversationId: item.conversation.id,
    conversationTitle: item.conversation.title,
    senderName: item.message.senderId.toLowerCase() === meId.toLowerCase() ? 'Bạn' : item.message.senderName || 'Người dùng',
    createdAt: item.message.createdAt,
    excerpt: messageExcerpt(item.message),
  };
}

/**
 * Màn "Tin nhắn đã lưu" (cả hai phía), dùng chung danh sách của chat nội bộ: mới lưu trước, kèm hội thoại và người gửi; "Xem trong cuộc trò chuyện" mở đúng
 * hội thoại và cuộn tới tin; "Bỏ lưu". `conversationId` + `conversationTitle`: có thêm bộ lọc "Cuộc này" (mở từ trong một hội thoại).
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
  const load = useCallback(
    async (filter: string | undefined, before: string | undefined): Promise<SavedMessageRowsPage> => {
      const page = await api.saved({ conversationId: filter, before });
      return { rows: page.items.map((item) => rowOf(item, meId)), next: page.hasMore ? page.nextBefore : null };
    },
    [api, meId],
  );
  return (
    <SharedSavedMessagesList
      load={load}
      unsave={(messageId) => api.save(messageId, false)}
      onOpen={onOpen}
      {...(conversationId ? { scope: { conversationId, ...(conversationTitle ? { conversationTitle } : {}) } } : {})}
    />
  );
}
