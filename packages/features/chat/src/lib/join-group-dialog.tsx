'use client';

import type { ChatConversationView, ChatJoinPreview } from '@enterprise-platform/contracts-chat';
import { chatGroupAvatarUrl } from '@enterprise-platform/contracts-chat';
import { useEffect, useState } from 'react';
import { chatApi } from './chat-api';
import styles from './chat.module.scss';
import info from './group-info.module.scss';
import { DialogFrame } from './group-ui';

/**
 * Tham gia nhóm bằng liên kết (`#chat/join/<mã>`): xem trước nhóm rồi "Tham gia nhóm" (hoặc "Gửi yêu cầu" khi nhóm bật duyệt thành viên mới).
 */
export function JoinGroupDialog({
  token,
  onClose,
  onJoined,
}: {
  token: string;
  onClose: () => void;
  /** Đã vào nhóm: mở cuộc đó. */
  onJoined: (conversation: ChatConversationView) => void;
}) {
  const [preview, setPreview] = useState<ChatJoinPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);

  useEffect(() => {
    let live = true;
    chatApi.joinPreview(token).then(
      (value) => live && setPreview(value),
      (cause: unknown) => live && setError(cause instanceof Error && cause.message ? cause.message : 'Liên kết mời không còn hiệu lực.'),
    );
    return () => {
      live = false;
    };
  }, [token]);

  const join = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await chatApi.joinByLink(token);
      if (result.status === 'pending' || !result.conversation) setSent(true);
      else {
        onJoined(result.conversation);
        onClose();
      }
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message : 'Không tham gia được nhóm.');
    } finally {
      setBusy(false);
    }
  };

  const pending = sent || preview?.pending === true;
  return (
    <DialogFrame
      labelId="chat-join-group"
      title="Tham gia nhóm"
      onClose={onClose}
      foot={
        preview ? (
          preview.joined ? (
            <button type="button" className={styles.primary} onClick={() => void chatApi.conversation(preview.conversationId).then((conversation) => (onJoined(conversation), onClose()))}>
              Mở nhóm
            </button>
          ) : (
            <>
              <button type="button" className={styles.ghost} onClick={onClose}>
                {pending ? 'Đóng' : 'Huỷ'}
              </button>
              {!pending ? (
                <button type="button" className={styles.primary} disabled={busy} onClick={() => void join()}>
                  {busy ? 'Đang xử lý…' : preview.requiresApproval ? 'Gửi yêu cầu' : 'Tham gia nhóm'}
                </button>
              ) : null}
            </>
          )
        ) : undefined
      }
    >
      {preview ? (
        <div className={info.joinCard}>
          {preview.avatarVersion !== null ? (
            <img src={chatGroupAvatarUrl(preview.conversationId, preview.avatarVersion)} alt="" width={64} height={64} style={{ borderRadius: 9999, objectFit: 'cover' }} />
          ) : null}
          <strong>{preview.title}</strong>
          <span>{preview.memberCount} thành viên</span>
          {pending ? <span>Đã gửi yêu cầu, chờ trưởng nhóm hoặc phó nhóm duyệt.</span> : null}
        </div>
      ) : !error ? (
        <p className={styles.emptyList}>Đang tải…</p>
      ) : null}
      {error ? (
        <p className={styles.formError} role="alert">
          {error}
        </p>
      ) : null}
    </DialogFrame>
  );
}
