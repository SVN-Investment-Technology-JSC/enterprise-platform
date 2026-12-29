'use client';

import type { ConnectConversationView, UpdateConnectConversationRequest } from '@enterprise-platform/contracts-connect';
import {
  ChatInfoChip,
  ChatInfoChips,
  ChatInfoDangerButton,
  ChatInfoDangerZone,
  ChatInfoField,
  ChatInfoFields,
  ChatInfoHero,
  ChatInfoNotice,
  ChatInfoPanel,
  ChatInfoSection,
} from '@enterprise-platform/feature-chat';
import { AlarmClock, Ban, Bell, BellOff, Eraser, LogOut, PencilLine, Pin, PinOff, Search, Star, Trash2 } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import type { ConnectBackend } from './connect-api';
import styles from './connect.module.css';
import cx from './customer-chat.module.css';
import { isDissolved, useCustomerConversationActions, useMutePicker } from './customer-conversation-actions';
import { GroupPanel } from './group-panel';
import { GroupW3Sections } from './group-w3-sections';
import { SharedSections } from './shared-sections';

/**
 * Cột "Thông tin hội thoại" của KHÁCH, dựng bằng bộ khối `ChatInfo*` của chat nội bộ: ảnh + tên (nhân viên đang chat hoặc nhóm), nút nhanh
 * (tìm, tắt thông báo có hạn, ghim, đổi tên gợi nhớ ở 1-1), nhóm (thành viên, vai trò, ghi chú, bình chọn), Ảnh/Video, Tệp, Liên kết, xoá lịch sử,
 * xoá hội thoại, rời nhóm, giải tán nhóm (trưởng nhóm). Hộp xác nhận và hộp đổi tên gợi nhớ là của chat nội bộ.
 * KHÔNG có thông tin nội bộ của doanh nghiệp (người phụ trách, ghi chú nội bộ, nhãn, chia sẻ) và không có số điện thoại của khách khác.
 */
export function CustomerInfoPanel({
  backend,
  conversation,
  meId,
  tenantName,
  title,
  subtitle,
  picture,
  onClose,
  onSearch,
  onPrefs,
  onChanged,
  onLeft,
  onOpenSaved,
  onJumpToMessage,
  onOpenReminders,
}: {
  readonly backend: ConnectBackend;
  readonly conversation: ConnectConversationView;
  readonly meId: string;
  readonly tenantName: string;
  readonly title: string;
  readonly subtitle: string;
  readonly picture: ReactNode;
  readonly onClose: () => void;
  readonly onSearch: () => void;
  /** Đổi tuỳ chọn riêng của khách (tắt thông báo có hạn, ghim...). */
  readonly onPrefs: (patch: UpdateConnectConversationRequest) => void;
  readonly onChanged: () => void;
  /** Khách rời nhóm hoặc xoá hội thoại: nơi dùng đóng hội thoại này. */
  readonly onLeft?: () => void;
  /** Mở màn "Tin nhắn đã lưu"; vắng thì không có nút. */
  readonly onOpenSaved?: () => void;
  /** "Xem tin nhắn gốc" của ảnh/tệp/link đã chia sẻ: nơi dùng đóng cột ở màn hẹp rồi tới tin. */
  readonly onJumpToMessage?: (messageId: string, attachmentId?: string) => void;
  /** Mở danh sách nhắc hẹn của khung chat; vắng thì không có nút. */
  readonly onOpenReminders?: () => void;
}) {
  const [error, setError] = useState<string>();
  const group = conversation.kind === 'group';
  const dissolved = isDissolved(conversation);
  const pinned = Boolean(conversation.pinnedAt);
  const mute = useMutePicker(conversation, onPrefs);
  const muteChip = useRef<HTMLSpanElement>(null);
  const actions = useCustomerConversationActions({
    realNameOf: (c) => c.title ?? tenantName,
    markRead: (id) => backend.markRead(id),
    onChanged: () => onChanged(),
    onRemoved: () => onLeft?.(),
    onError: setError,
  });

  return (
    <>
      <ChatInfoPanel onClose={onClose}>
        <ChatInfoHero avatar={picture} title={title} subtitle={subtitle}>
          <ChatInfoChips>
            <ChatInfoChip icon={<Search aria-hidden="true" />} onClick={onSearch}>
              Tìm tin
            </ChatInfoChip>
            {onOpenReminders ? (
              <ChatInfoChip icon={<AlarmClock aria-hidden="true" />} onClick={onOpenReminders}>
                Nhắc hẹn
              </ChatInfoChip>
            ) : null}
            <span ref={muteChip} style={{ display: 'contents' }}>
              <ChatInfoChip
                icon={mute.muted ? <Bell aria-hidden="true" /> : <BellOff aria-hidden="true" />}
                title={mute.muted ? `Đang tắt thông báo ${mute.note}` : 'Tắt thông báo trong 1 giờ, 4 giờ, đến 8:00 sáng mai hoặc đến khi mở lại'}
                onClick={() => mute.toggle(muteChip.current?.firstElementChild as HTMLElement | null)}
              >
                {mute.muted ? 'Bật thông báo' : 'Tắt thông báo'}
              </ChatInfoChip>
            </span>
            <ChatInfoChip
              icon={pinned ? <PinOff aria-hidden="true" /> : <Pin aria-hidden="true" />}
              title={pinned ? 'Bỏ ghim khỏi đầu danh sách' : 'Ghim lên đầu danh sách'}
              onClick={() => onPrefs({ pinned: !pinned })}
            >
              {pinned ? 'Bỏ ghim' : 'Ghim'}
            </ChatInfoChip>
            {!group ? (
              <ChatInfoChip icon={<PencilLine aria-hidden="true" />} title="Đặt tên riêng chỉ mình bạn thấy" onClick={() => actions.rename(conversation)}>
                Đổi tên gợi nhớ
              </ChatInfoChip>
            ) : null}
            {onOpenSaved ? (
              <ChatInfoChip icon={<Star aria-hidden="true" />} title="Xem lại các tin bạn đã lưu" onClick={onOpenSaved}>
                Tin đã lưu
              </ChatInfoChip>
            ) : null}
          </ChatInfoChips>
          {error ? <ChatInfoNotice alert>{error}</ChatInfoNotice> : null}
        </ChatInfoHero>

        {group ? (
          <ChatInfoSection title="Nhóm">
            {dissolved ? <ChatInfoNotice>Nhóm đã giải tán: chỉ còn xem lại tin nhắn cũ.</ChatInfoNotice> : null}
            <div className={`${styles.vars} ${cx.groupBox}`} style={{ background: 'transparent' }}>
              <GroupPanel kind="customer" conversationId={conversation.id} meId={meId} people={conversation.people} backend={backend} onChanged={onChanged} />
            </div>
            <GroupW3Sections side="customer" conversation={conversation} meId={meId} meName={conversation.people.find((p) => p.id === meId)?.displayName ?? 'Bạn'} onChanged={onChanged} />
          </ChatInfoSection>
        ) : (
          <ChatInfoSection title="Thông tin">
            <ChatInfoFields>
              <ChatInfoField label="Doanh nghiệp">{tenantName}</ChatInfoField>
              {conversation.alias ? <ChatInfoField label="Tên thật">{conversation.title ?? tenantName}</ChatInfoField> : null}
              <ChatInfoField label="Thông báo">{mute.muted ? `Đang tắt ${mute.note}` : 'Đang bật'}</ChatInfoField>
            </ChatInfoFields>
          </ChatInfoSection>
        )}

        <SharedSections backend={backend} conversationId={conversation.id} {...(onJumpToMessage ? { onShowMessage: onJumpToMessage } : {})} />

        <ChatInfoDangerZone>
          <ChatInfoDangerButton icon={<Eraser aria-hidden="true" />} onClick={() => actions.confirm('clear', conversation)}>
            Xoá lịch sử trò chuyện
          </ChatInfoDangerButton>
          <ChatInfoDangerButton icon={<Trash2 aria-hidden="true" />} onClick={() => actions.confirm('delete', conversation)}>
            Xoá hội thoại
          </ChatInfoDangerButton>
          {group && !dissolved ? (
            <ChatInfoDangerButton icon={<LogOut aria-hidden="true" />} onClick={() => actions.confirm('leave', conversation)}>
              Rời nhóm
            </ChatInfoDangerButton>
          ) : null}
          {group && !dissolved && conversation.myRole === 'owner' ? (
            <ChatInfoDangerButton icon={<Ban aria-hidden="true" />} onClick={() => actions.confirm('dissolve', conversation)}>
              Giải tán nhóm
            </ChatInfoDangerButton>
          ) : null}
        </ChatInfoDangerZone>
      </ChatInfoPanel>

      {mute.menu}
      {actions.dialogs}
    </>
  );
}
