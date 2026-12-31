'use client';

import { CHAT_COMPANY_TITLE, type ChatConversationView } from '@enterprise-platform/contracts-chat';
import { toast } from '@enterprise-platform/shared-ui';
import { Check } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { chatApi } from './chat-api';
import { useChat } from './chat-context';
import { fold, matchesPerson } from './chat-model';
import { rankByName } from './name-rank';
import styles from './chat.module.scss';
import { Shell } from './conversation-dialogs';
import { ConversationAvatar } from './conversation-avatar';
import { usePeople } from './people-directory';
import { UserAvatar } from './user-avatar';

/** Chuyển tiếp một tin tối đa tới chừng này cuộc cùng lúc (khớp `CHAT_MAX_FORWARD_TARGETS` của máy chủ). */
export const FORWARD_MAX_TARGETS = 5;
const MAX_PEOPLE_SHOWN = 8;

/** Đích chuyển tiếp: cuộc trò chuyện đã có, hoặc một người chưa có chat 1-1 (mở rồi mới chuyển). */
type Target = { readonly key: string; readonly conversationId?: string; readonly userId?: string };

export function conversationTitle(conversation: ChatConversationView, nameOf: (userId: string) => string): string {
  if (conversation.kind === 'direct') return nameOf(conversation.peerUserId ?? '');
  if (conversation.kind === 'company') return conversation.title ?? CHAT_COMPANY_TITLE;
  return conversation.title ?? 'Nhóm';
}

/** Thuộc tính của hộp "Chuyển tiếp tin nhắn" (dùng chung cho bản trong ChatProvider và bản đứng riêng). */
export interface ForwardDialogProps {
  /** Nội dung chữ của tin, để xem lại trước khi chuyển. */
  body: string;
  attachmentCount: number;
  /** `false` nếu tệp đính kèm không chuyển theo được (báo rõ để người dùng biết). */
  attachmentsForwarded: boolean;
  forward: (conversationIds: string[]) => Promise<void>;
  onClose: () => void;
  /** Dùng lại hộp này cho "Gửi vào chat" (menu chuột phải): đổi tiêu đề, nhãn nút và câu báo xong. */
  title?: string;
  actionLabel?: string;
  busyLabel?: string;
  doneMessage?: (count: number) => string;
}

/**
 * Hộp "Chuyển tiếp tin nhắn": chọn tối đa vài cuộc trò chuyện (hoặc người chưa nhắn bao giờ) rồi gửi. Chat nội bộ và trao
 * đổi công việc dùng chung; `forward` do nơi dùng cung cấp (chat nội bộ chuyển cả tệp, trao đổi công việc chỉ chuyển chữ).
 */
export function ForwardDialog(props: ForwardDialogProps) {
  const { conversations, me } = useChat();
  return <ForwardDialogView {...props} conversations={conversations} meId={me.userId} />;
}

/**
 * Hộp chuyển tiếp cho nơi KHÔNG nằm trong ChatProvider (khung trao đổi của phân hệ Dự án & Công việc): tự tải danh sách cuộc trò
 * chuyện của mình một lần khi mở. Chưa tải xong vẫn tìm được người để mở chat 1-1 rồi chuyển.
 */
export function StandaloneForwardDialog({ meId, ...props }: ForwardDialogProps & { meId: string }) {
  const [conversations, setConversations] = useState<readonly ChatConversationView[]>([]);
  useEffect(() => {
    let active = true;
    void chatApi
      .conversations()
      .then((list) => {
        if (active) setConversations(list.items);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);
  return <ForwardDialogView {...props} conversations={conversations} meId={meId} />;
}

function ForwardDialogView({
  body,
  attachmentCount,
  attachmentsForwarded,
  forward,
  onClose,
  title = 'Chuyển tiếp tin nhắn',
  actionLabel = 'Chuyển tiếp',
  busyLabel = 'Đang chuyển…',
  doneMessage = (count: number) => `Đã chuyển tiếp tới ${count} cuộc trò chuyện.`,
  conversations,
  meId,
}: ForwardDialogProps & { readonly conversations: readonly ChatConversationView[]; readonly meId: string }) {
  const { people, byId } = usePeople();
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<readonly Target[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const myId = meId.toLowerCase();
  const needle = fold(query.trim());

  const rows = useMemo(
    () =>
      rankByName(conversations
        .map((conversation) => ({ conversation, title: conversationTitle(conversation, (id) => byId.get(id.toLowerCase())?.fullName ?? 'Người dùng') }))
        .filter((row) => !needle || fold(row.title).includes(needle)), query, (row) => [row.title]),
    [conversations, byId, needle, query],
  );
  const direct = useMemo(() => new Set(conversations.map((conversation) => conversation.peerUserId?.toLowerCase()).filter(Boolean)), [conversations]);
  const others = useMemo(
    () =>
      needle
        ? rankByName(
            people.filter((person) => person.id.toLowerCase() !== myId && !direct.has(person.id.toLowerCase()) && matchesPerson(person, query.trim())),
            query,
            (person) => [person.fullName],
          ).slice(0, MAX_PEOPLE_SHOWN)
        : [],
    [people, direct, myId, needle, query],
  );

  const isPicked = (key: string) => picked.some((target) => target.key === key);
  const toggle = (target: Target) => {
    setError(null);
    setPicked((current) => {
      if (current.some((entry) => entry.key === target.key)) return current.filter((entry) => entry.key !== target.key);
      if (current.length >= FORWARD_MAX_TARGETS) {
        setError(`Chỉ chuyển tiếp được tới tối đa ${FORWARD_MAX_TARGETS} cuộc cùng lúc.`);
        return current;
      }
      return [...current, target];
    });
  };

  const submit = async () => {
    if (picked.length === 0 || busy) return;
    setBusy(true);
    setError(null);
    try {
      const ids: string[] = [];
      for (const target of picked) {
        ids.push(target.conversationId ?? (await chatApi.direct(target.userId as string)).id);
      }
      await forward([...new Set(ids)]);
      toast.success(doneMessage(ids.length));
      onClose();
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message : 'Không chuyển tiếp được tin nhắn.');
      setBusy(false);
    }
  };

  const preview = body.replace(/\s+/g, ' ').trim();
  return (
    <Shell
      labelId="chat-forward"
      title={title}
      description="Chọn nơi nhận (tối đa 5)."
      onClose={onClose}
      foot={
        <div className={styles.dialogFoot}>
          <button type="button" className={styles.ghost} onClick={onClose} disabled={busy}>
            Huỷ
          </button>
          <button type="button" className={styles.primary} disabled={busy || picked.length === 0} onClick={() => void submit()}>
            {busy ? busyLabel : picked.length > 0 ? `${actionLabel} (${picked.length})` : actionLabel}
          </button>
        </div>
      }
    >
      <div className={styles.dialogBody}>
        <blockquote className={styles.forwardPreview}>
          {preview ? preview.slice(0, 200) : 'Tin nhắn có tệp đính kèm'}
          {attachmentCount > 0 ? (
            <small>
              {attachmentsForwarded
                ? `Kèm ${attachmentCount} tệp đính kèm.`
                : `Có ${attachmentCount} tệp đính kèm: tệp không chuyển theo được, chỉ chuyển phần chữ.`}
            </small>
          ) : null}
        </blockquote>
        <input
          type="search"
          className={styles.forwardSearch}
          value={query}
          placeholder="Tìm cuộc trò chuyện hoặc người"
          aria-label="Tìm nơi nhận"
          autoFocus
          onChange={(event) => setQuery(event.target.value)}
        />
        <div className={styles.pickList} role="listbox" aria-multiselectable="true" aria-label="Nơi nhận">
          {rows.map(({ conversation, title }) => {
            const key = `c:${conversation.id}`;
            const on = isPicked(key);
            return (
              <button
                key={key}
                type="button"
                role="option"
                aria-selected={on}
                className={on ? `${styles.pickRow} ${styles.pickRowOn}` : styles.pickRow}
                disabled={busy}
                onClick={() => toggle({ key, conversationId: conversation.id })}
              >
                <ConversationAvatar conversation={conversation} size={30} />
                <span className={styles.pickInfo}>
                  <span className={styles.pickName}>{title}</span>
                  {conversation.kind === 'group' ? <small className={styles.pickEmail}>{conversation.memberCount} thành viên</small> : null}
                </span>
                {on ? <Check aria-hidden="true" className={styles.pickCheck} /> : null}
              </button>
            );
          })}
          {others.map((person) => {
            const key = `u:${person.id}`;
            const on = isPicked(key);
            return (
              <button
                key={key}
                type="button"
                role="option"
                aria-selected={on}
                className={on ? `${styles.pickRow} ${styles.pickRowOn}` : styles.pickRow}
                disabled={busy}
                onClick={() => toggle({ key, userId: person.id })}
              >
                <UserAvatar userId={person.id} name={person.fullName} size={30} />
                <span className={styles.pickInfo}>
                  <span className={styles.pickName}>{person.fullName}</span>
                  <small className={styles.pickEmail}>{person.email}</small>
                </span>
                {on ? <Check aria-hidden="true" className={styles.pickCheck} /> : null}
              </button>
            );
          })}
          {rows.length === 0 && others.length === 0 ? <p className={styles.emptyList}>Không tìm thấy nơi nhận phù hợp.</p> : null}
        </div>
        {error ? (
          <p className={styles.formError} role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </Shell>
  );
}
