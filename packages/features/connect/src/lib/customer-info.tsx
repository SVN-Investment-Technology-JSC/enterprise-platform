'use client';

import type { ConnectConversationView } from '@enterprise-platform/contracts-connect';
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
import { Bell, BellOff, Eraser, LogOut, Pin, PinOff, Search } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type { ConnectBackend } from './connect-api';
import { customerApi } from './connect-api';
import styles from './connect.module.css';
import cx from './customer-chat.module.css';
import { GroupPanel } from './group-panel';
import { SharedSections } from './shared-sections';
import { Dialog } from './ui-parts';
import ui from './ui.module.css';

type Confirm = 'clear' | 'leave';

const CONFIRM_TEXT: Record<Confirm, { title: string; body: string; ok: string; busy: string }> = {
  clear: {
    title: 'Xoá lịch sử trò chuyện?',
    body: 'Tin nhắn cũ chỉ bị xoá ở phía bạn. Doanh nghiệp vẫn giữ lịch sử và bạn vẫn nhận tin mới.',
    ok: 'Xoá lịch sử',
    busy: 'Đang xoá…',
  },
  leave: {
    title: 'Rời nhóm?',
    body: 'Bạn sẽ không nhận tin của nhóm này nữa. Muốn vào lại thì cần được mời lại.',
    ok: 'Rời nhóm',
    busy: 'Đang rời…',
  },
};

/**
 * Cột "Thông tin hội thoại" của KHÁCH, dựng bằng bộ khối `ChatInfo*` của chat nội bộ: ảnh + tên (nhân viên đang chat hoặc nhóm), nút nhanh
 * (tìm, tắt thông báo, ghim), nhóm (thành viên, vai trò, ghi chú, bình chọn), Ảnh/Video, Tệp, Liên kết, xoá lịch sử, rời nhóm.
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
  onToggleMute,
  onChanged,
  onLeft,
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
  readonly onToggleMute: () => void;
  readonly onChanged: () => void;
  readonly onLeft?: () => void;
}) {
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [pinError, setPinError] = useState<string>();
  const group = conversation.kind === 'group';
  const pinned = Boolean(conversation.pinnedAt);

  const act = async (kind: Confirm) => {
    setBusy(true);
    setError(undefined);
    try {
      if (kind === 'clear') await customerApi.clearHistory(conversation.id);
      else await customerApi.leave(conversation.id);
      setConfirm(null);
      onChanged();
      if (kind === 'leave') onLeft?.();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Thao tác không thành công.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <ChatInfoPanel onClose={onClose}>
        <ChatInfoHero avatar={picture} title={title} subtitle={subtitle}>
          <ChatInfoChips>
            <ChatInfoChip icon={<Search aria-hidden="true" />} onClick={onSearch}>
              Tìm tin
            </ChatInfoChip>
            <ChatInfoChip icon={conversation.muted ? <Bell aria-hidden="true" /> : <BellOff aria-hidden="true" />} onClick={onToggleMute}>
              {conversation.muted ? 'Bật thông báo' : 'Tắt thông báo'}
            </ChatInfoChip>
            <ChatInfoChip
              icon={pinned ? <PinOff aria-hidden="true" /> : <Pin aria-hidden="true" />}
              title={pinned ? 'Bỏ ghim khỏi đầu danh sách' : 'Ghim lên đầu danh sách'}
              onClick={() => {
                setPinError(undefined);
                void customerApi
                  .updateConversation(conversation.id, { pinned: !pinned })
                  .then(onChanged)
                  .catch((cause: unknown) => setPinError(cause instanceof Error ? cause.message : 'Không ghim được.'));
              }}
            >
              {pinned ? 'Bỏ ghim' : 'Ghim'}
            </ChatInfoChip>
          </ChatInfoChips>
          {pinError ? <ChatInfoNotice alert>{pinError}</ChatInfoNotice> : null}
        </ChatInfoHero>

        {group ? (
          <ChatInfoSection title="Nhóm">
            <div className={`${styles.vars} ${cx.groupBox}`} style={{ background: 'transparent' }}>
              <GroupPanel kind="customer" conversationId={conversation.id} meId={meId} people={conversation.people} backend={backend} onChanged={onChanged} />
            </div>
          </ChatInfoSection>
        ) : (
          <ChatInfoSection title="Thông tin">
            <ChatInfoFields>
              <ChatInfoField label="Doanh nghiệp">{tenantName}</ChatInfoField>
              <ChatInfoField label="Thông báo">{conversation.muted ? 'Đang tắt' : 'Đang bật'}</ChatInfoField>
            </ChatInfoFields>
          </ChatInfoSection>
        )}

        <SharedSections backend={backend} conversationId={conversation.id} />

        <ChatInfoDangerZone>
          <ChatInfoDangerButton icon={<Eraser aria-hidden="true" />} onClick={() => setConfirm('clear')}>
            Xoá lịch sử trò chuyện
          </ChatInfoDangerButton>
          {group ? (
            <ChatInfoDangerButton icon={<LogOut aria-hidden="true" />} onClick={() => setConfirm('leave')}>
              Rời nhóm
            </ChatInfoDangerButton>
          ) : null}
        </ChatInfoDangerZone>
      </ChatInfoPanel>

      {confirm ? (
        <Dialog label={CONFIRM_TEXT[confirm].title} onClose={() => (busy ? undefined : setConfirm(null))}>
          <div className={cx.dialogBody}>
            <p style={{ margin: 0 }}>{CONFIRM_TEXT[confirm].body}</p>
            {error ? (
              <p role="alert" style={{ margin: 0, color: 'var(--danger)' }}>
                {error}
              </p>
            ) : null}
            <div className={cx.actions}>
              <button type="button" className={ui.btn} disabled={busy} onClick={() => setConfirm(null)}>
                Huỷ
              </button>
              <button type="button" className={`${ui.btn} ${ui.primary}`} style={{ background: 'var(--danger)', borderColor: 'var(--danger)' }} disabled={busy} onClick={() => void act(confirm)}>
                {busy ? CONFIRM_TEXT[confirm].busy : CONFIRM_TEXT[confirm].ok}
              </button>
            </div>
          </div>
        </Dialog>
      ) : null}
    </>
  );
}
