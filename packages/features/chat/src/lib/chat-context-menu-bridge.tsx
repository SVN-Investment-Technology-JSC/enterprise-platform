'use client';

import { registerContextMenuCapability } from '@enterprise-platform/shared-ui/context-menu';
import { useEffect, useState } from 'react';
import { chatApi } from './chat-api';
import { openChat } from './chat-context';
import { ForwardDialog } from './forward-dialog';

interface SharePayload {
  readonly title: string;
  readonly url?: string;
  readonly text?: string;
}

/** Nội dung tin gửi đi: đoạn chữ (hoặc tên đối tượng) và đường dẫn ở dòng dưới. */
export function shareMessageBody(payload: SharePayload): string {
  const head = (payload.text ?? payload.title).trim();
  return [head, payload.url].filter((part) => part && part.length > 0).join('\n');
}

/**
 * Cầu nối khung chat với menu chuột phải dùng chung (gắn trong `ChatProvider`): khi chat có mặt thì menu ở mọi màn có
 * "Mở chat", "Nhắn tin" (trên người dùng) và "Gửi vào chat" (dòng, liên kết, chữ đang bôi đen). "Gửi vào chat" dùng lại
 * hộp chọn nơi nhận của "Chuyển tiếp" và gửi một tin chữ bằng đúng API gửi tin của chat.
 */
export function ChatContextMenuBridge() {
  const [sharing, setSharing] = useState<SharePayload | null>(null);

  useEffect(() => {
    const offs = [
      registerContextMenuCapability('openChat', () => openChat()),
      registerContextMenuCapability('messageUser', (userId) => openChat({ userId })),
      registerContextMenuCapability('shareToChat', (payload) => setSharing(payload)),
    ];
    return () => offs.forEach((off) => off());
  }, []);

  if (!sharing) return null;
  const body = shareMessageBody(sharing);
  return (
    <ForwardDialog
      title="Gửi vào chat"
      actionLabel="Gửi"
      busyLabel="Đang gửi…"
      doneMessage={(count) => `Đã gửi tới ${count} cuộc trò chuyện.`}
      body={body}
      attachmentCount={0}
      attachmentsForwarded
      forward={async (conversationIds) => {
        for (const id of conversationIds) await chatApi.send(id, { body });
      }}
      onClose={() => setSharing(null)}
    />
  );
}
