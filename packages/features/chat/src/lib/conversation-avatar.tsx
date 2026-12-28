'use client';

import { chatGroupAvatarUrl, isChatCompanyWide, type ChatConversationView } from '@enterprise-platform/contracts-chat';
import { Building2, Users } from 'lucide-react';
import { useEffect, useState, type CSSProperties } from 'react';
import styles from './chat.module.scss';
import { UserAvatar } from './user-avatar';

export interface ConversationAvatarProps {
  readonly conversation: Pick<ChatConversationView, 'id' | 'kind' | 'peerUserId' | 'avatarVersion'>;
  readonly size?: number;
  /** Chỉ dùng cho chat 1-1: chấm trực tuyến/ngoại tuyến của người kia. */
  readonly presence?: 'online' | 'offline';
}

/**
 * Ảnh của một cuộc trò chuyện: 1-1 là ảnh người kia, nhóm và cuộc chung toàn công ty có ảnh thì hiện ảnh đó (lỗi ảnh thì rơi
 * về icon mặc định: icon nhóm, hoặc icon toà nhà với cuộc chung).
 */
export function ConversationAvatar({ conversation, size = 38, presence }: ConversationAvatarProps) {
  const version = conversation.kind === 'group' || conversation.kind === 'company' ? (conversation.avatarVersion ?? null) : null;
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [conversation.id, version]);

  if (conversation.kind === 'direct') return <UserAvatar userId={conversation.peerUserId} size={size} presence={presence} />;

  const style = { width: size, height: size } as CSSProperties;
  if (version !== null && !failed) {
    return (
      <span className={`${styles.groupIcon} ${styles.groupAvatar}`} style={style} aria-hidden="true">
        <img
          src={chatGroupAvatarUrl(conversation.id, version)}
          alt=""
          loading="lazy"
          draggable={false}
          onError={() => setFailed(true)}
        />
      </span>
    );
  }
  return (
    <span className={styles.groupIcon} style={style} aria-hidden="true">
      {isChatCompanyWide(conversation) ? <Building2 /> : <Users />}
    </span>
  );
}
