'use client';

import type { ChatConversationView } from '@enterprise-platform/contracts-chat';
import { Bell, BellOff, Pin, PinOff, Search, Settings, UserPlus, UsersRound } from 'lucide-react';
import { useRef, useState } from 'react';
import type { ConversationPrefsChange } from './chat-context';
import { ConversationMenu } from './conversation-menu';
import { isMutedNow, MUTE_CHOICES, muteNote, muteUntil } from './conversation-prefs';
import info from './group-info.module.scss';

/**
 * Hàng nút nhanh dưới tên (như Zalo): Tắt thông báo (có hạn), Ghim hội thoại, rồi theo loại cuộc: nhóm có "Thêm thành viên" và
 * (trưởng/phó nhóm) "Quản lý nhóm"; 1-1 có "Tạo nhóm trò chuyện"; cuối hàng là "Tìm tin nhắn". Cuộc chung chỉ có tắt thông báo và tìm.
 */
export function InfoQuickActions({
  conversation,
  canAddMembers,
  canManage,
  onPrefs,
  onSearch,
  onAddMembers,
  onCreateGroup,
  onManage,
}: {
  conversation: ChatConversationView;
  canAddMembers: boolean;
  canManage: boolean;
  onPrefs: (patch: ConversationPrefsChange) => void;
  onSearch: () => void;
  onAddMembers: () => void;
  onCreateGroup: () => void;
  onManage: () => void;
}) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const muteButton = useRef<HTMLButtonElement>(null);
  const muted = isMutedNow(conversation);
  const pinned = Boolean(conversation.pinnedAt);
  const isCompany = conversation.kind === 'company';

  const toggleMute = () => {
    if (muted) {
      onPrefs({ muted: false });
      return;
    }
    const rect = muteButton.current?.getBoundingClientRect();
    setMenu(menu ? null : { x: (rect?.left ?? 0) + 4, y: (rect?.bottom ?? 0) + 4 });
  };

  return (
    <div className={info.quickRow} role="group" aria-label="Thao tác nhanh">
      <button
        ref={muteButton}
        type="button"
        className={info.quick}
        aria-haspopup={muted ? undefined : 'menu'}
        aria-expanded={muted ? undefined : menu !== null}
        aria-pressed={muted}
        title={muted ? `Đang tắt thông báo ${muteNote(conversation)}` : 'Tắt thông báo'}
        onClick={toggleMute}
      >
        <span className={info.quickIcon}>{muted ? <BellOff aria-hidden="true" /> : <Bell aria-hidden="true" />}</span>
        {muted ? 'Bật thông báo' : 'Tắt thông báo'}
      </button>
      {!isCompany ? (
        <button type="button" className={info.quick} aria-pressed={pinned} onClick={() => onPrefs({ pinned: !pinned })}>
          <span className={info.quickIcon}>{pinned ? <PinOff aria-hidden="true" /> : <Pin aria-hidden="true" />}</span>
          {pinned ? 'Bỏ ghim hội thoại' : 'Ghim hội thoại'}
        </button>
      ) : null}
      {conversation.kind === 'direct' ? (
        <button type="button" className={info.quick} onClick={onCreateGroup}>
          <span className={info.quickIcon}>
            <UsersRound aria-hidden="true" />
          </span>
          Tạo nhóm trò chuyện
        </button>
      ) : null}
      {conversation.kind === 'group' && canAddMembers ? (
        <button type="button" className={info.quick} onClick={onAddMembers}>
          <span className={info.quickIcon}>
            <UserPlus aria-hidden="true" />
          </span>
          Thêm thành viên
        </button>
      ) : null}
      {conversation.kind === 'group' && canManage ? (
        <button type="button" className={info.quick} onClick={onManage}>
          <span className={info.quickIcon}>
            <Settings aria-hidden="true" />
          </span>
          Quản lý nhóm
        </button>
      ) : null}
      <button type="button" className={info.quick} onClick={onSearch}>
        <span className={info.quickIcon}>
          <Search aria-hidden="true" />
        </span>
        Tìm tin nhắn
      </button>
      {menu ? (
        <ConversationMenu
          x={menu.x}
          y={menu.y}
          label="Tắt thông báo"
          items={MUTE_CHOICES.map((choice) => ({
            id: `mute-${choice.id}`,
            label: choice.label,
            onSelect: () => onPrefs({ muted: true, mutedUntil: muteUntil(choice.id) }),
          }))}
          onClose={() => setMenu(null)}
        />
      ) : null}
    </div>
  );
}
