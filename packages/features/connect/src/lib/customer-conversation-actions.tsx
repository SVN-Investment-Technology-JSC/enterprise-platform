'use client';

import { CONNECT_ALIAS_MAX_LENGTH, type ConnectConversationView, type UpdateConnectConversationRequest } from '@enterprise-platform/contracts-connect';
import {
  AliasDialog,
  ConversationMenu,
  conversationMenuItems,
  DeleteConversationDialog,
  isMutedNow,
  MUTE_CHOICES,
  muteNote,
  muteUntil,
  showsUnread,
  type MenuItemSpec,
} from '@enterprise-platform/feature-chat';
import { Bell, BellOff } from 'lucide-react';
import { useCallback, useState, type ReactNode } from 'react';
import { createGroupApi, customerApi } from './connect-api';

/**
 * Thao tác của KHÁCH trên một cuộc trò chuyện, dùng chung cho menu của danh sách (chuột phải, nút "…", nhấn giữ) và cột "Thông tin hội thoại":
 * ghim, tắt thông báo có hạn, đánh dấu chưa đọc/đã đọc, tên gợi nhớ (1-1), ẩn, xoá lịch sử, xoá hội thoại, rời nhóm, giải tán nhóm (trưởng nhóm).
 * Nhãn, thứ tự và hộp xác nhận lấy đúng của chat nội bộ (`conversationMenuItems`, `AliasDialog`, `DeleteConversationDialog`).
 */

export type CustomerConfirm = 'clear' | 'delete' | 'leave' | 'dissolve';

export const CUSTOMER_CONFIRM_TEXT: Record<CustomerConfirm, { title: string; body: string; ok: string; busy: string; error: string }> = {
  clear: {
    title: 'Xoá lịch sử trò chuyện?',
    body: 'Tin nhắn cũ chỉ bị xoá ở phía bạn. Doanh nghiệp vẫn giữ lịch sử và bạn vẫn nhận tin mới.',
    ok: 'Xoá lịch sử',
    busy: 'Đang xoá…',
    error: 'Không xoá được lịch sử trò chuyện.',
  },
  delete: {
    title: 'Xoá hội thoại?',
    body: 'Toàn bộ tin nhắn của cuộc trò chuyện này sẽ bị xoá khỏi tài khoản của bạn và cuộc trò chuyện biến khỏi danh sách. Doanh nghiệp và những người khác vẫn thấy đủ tin nhắn; khi có tin mới, cuộc trò chuyện hiện lại. Hành động này không hoàn tác được.',
    ok: 'Xoá hội thoại',
    busy: 'Đang xoá…',
    error: 'Không xoá được hội thoại.',
  },
  leave: {
    title: 'Rời nhóm?',
    body: 'Bạn sẽ không nhận tin của nhóm này nữa. Muốn vào lại thì cần được mời lại.',
    ok: 'Rời nhóm',
    busy: 'Đang rời…',
    error: 'Không rời nhóm được.',
  },
  dissolve: {
    title: 'Giải tán nhóm?',
    body: 'Mọi thành viên sẽ không gửi tin trong nhóm được nữa; lịch sử vẫn còn để xem lại. Hành động này không hoàn tác được.',
    ok: 'Giải tán nhóm',
    busy: 'Đang giải tán…',
    error: 'Không giải tán được nhóm.',
  },
};

/** Tên hiện của một cuộc với khách: tên gợi nhớ (chỉ 1-1, chỉ khách thấy) hoặc tên thật. */
export function shownTitle(conversation: Pick<ConnectConversationView, 'kind' | 'alias'>, realName: string): string {
  const alias = conversation.kind === 'group' ? '' : (conversation.alias ?? '').trim();
  return alias || realName;
}

/** Nhóm đã giải tán: chỉ còn xem lịch sử. */
export const isDissolved = (conversation: Pick<ConnectConversationView, 'dissolvedAt'>): boolean => Boolean(conversation.dissolvedAt);

export interface CustomerMenuHandlers {
  readonly onPrefs: (patch: UpdateConnectConversationRequest) => void;
  readonly onMarkRead: () => void;
  readonly onRename: () => void;
  /** "Đổi tên nhóm" (nhóm còn hoạt động, người được đổi thông tin nhóm); vắng thì không có mục. */
  readonly onRenameGroup?: () => void;
  readonly onConfirm: (kind: CustomerConfirm) => void;
}

/** Khách được đổi tên nhóm: trưởng/phó nhóm, hoặc thành viên khi nhóm cho đổi thông tin (máy chủ kiểm lại). */
export function canRenameCustomerGroup(conversation: ConnectConversationView): boolean {
  if (conversation.kind !== 'group' || isDissolved(conversation)) return false;
  const manager = conversation.myRole === 'owner' || conversation.myRole === 'deputy';
  return manager || conversation.groupSettings?.membersEditInfo !== false;
}

/**
 * Mục menu của một cuộc: ĐÚNG bộ dựng chung của chat nội bộ (`conversationMenuItems`, chuẩn thao tác chat mục 4): Ghim · Đánh dấu chưa đọc/đã đọc · Đổi tên
 * gợi nhớ (1-1) · Đổi tên nhóm · Tắt thông báo / Bật thông báo · Ẩn trò chuyện │ Xoá lịch sử trò chuyện · Rời nhóm · Giải tán nhóm (trưởng nhóm) · Xoá hội thoại.
 */
export function customerConversationMenu(conversation: ConnectConversationView, handlers: CustomerMenuHandlers, now: Date = new Date()): MenuItemSpec[] {
  const group = conversation.kind === 'group';
  const dissolved = isDissolved(conversation);
  return conversationMenuItems({
    pinned: Boolean(conversation.pinnedAt),
    unread: showsUnread({ unread: conversation.unreadCount, markedUnread: conversation.markedUnread }),
    muted: isMutedNow(conversation, now),
    muteNote: muteNote(conversation, now),
    canAddToGroup: false,
    canDelete: true,
    now,
    onRename: group ? undefined : handlers.onRename,
    onRenameGroup: handlers.onRenameGroup && canRenameCustomerGroup(conversation) ? handlers.onRenameGroup : undefined,
    onPin: (pinned) => handlers.onPrefs({ pinned }),
    onMarkUnread: (unread) => (unread ? handlers.onPrefs({ markedUnread: true }) : handlers.onMarkRead()),
    onAddToGroup: () => undefined,
    onMute: (mutedUntil) => handlers.onPrefs({ muted: true, mutedUntil }),
    onUnmute: () => handlers.onPrefs({ muted: false }),
    onHide: () => handlers.onPrefs({ hidden: true }),
    onDelete: () => handlers.onConfirm('delete'),
    onClearHistory: () => handlers.onConfirm('clear'),
    onLeave: group && !dissolved ? () => handlers.onConfirm('leave') : undefined,
    onDissolve: group && !dissolved && conversation.myRole === 'owner' ? () => handlers.onConfirm('dissolve') : undefined,
  });
}

export interface CustomerActionsOptions {
  /** Tên thật của cuộc (để hộp đổi tên gợi nhớ hiện "Tên thật"). */
  readonly realNameOf: (conversation: ConnectConversationView) => string;
  /** Đánh dấu đã đọc (API của khung chat: `backend.markRead`). */
  readonly markRead: (conversationId: string) => Promise<unknown>;
  /** Áp ngay lên dòng trước khi máy chủ trả lời (cập nhật lạc quan); vắng thì chỉ chờ tải lại. */
  readonly onPatched?: (conversationId: string, patch: UpdateConnectConversationRequest) => void;
  /** Sau mỗi thao tác thành công (tải lại danh sách / khung chat). */
  readonly onChanged: (conversationId: string, action: CustomerConfirm | 'prefs' | 'read' | 'alias') => void;
  /** Cuộc rời khỏi danh sách của khách (ẩn, xoá hội thoại, rời nhóm). */
  readonly onRemoved?: (conversationId: string) => void;
  readonly onError: (message: string) => void;
}

/** Bộ thao tác + các hộp (xác nhận, đổi tên gợi nhớ) của khách cho một chỗ dùng (danh sách hoặc cột thông tin). */
export function useCustomerConversationActions(options: CustomerActionsOptions): {
  readonly menuFor: (conversation: ConnectConversationView) => MenuItemSpec[];
  readonly setPrefs: (conversation: ConnectConversationView, patch: UpdateConnectConversationRequest) => Promise<void>;
  readonly confirm: (kind: CustomerConfirm, conversation: ConnectConversationView) => void;
  readonly rename: (conversation: ConnectConversationView) => void;
  readonly dialogs: ReactNode;
} {
  const { realNameOf, markRead, onPatched, onChanged, onRemoved, onError } = options;
  const [asking, setAsking] = useState<{ kind: CustomerConfirm; conversation: ConnectConversationView } | null>(null);
  const [renaming, setRenaming] = useState<ConnectConversationView | null>(null);
  const [renamingGroup, setRenamingGroup] = useState<ConnectConversationView | null>(null);

  const setPrefs = useCallback(
    async (conversation: ConnectConversationView, patch: UpdateConnectConversationRequest) => {
      onPatched?.(conversation.id, patch);
      if (patch.hidden) onRemoved?.(conversation.id);
      try {
        await customerApi.updateConversation(conversation.id, patch);
      } catch (cause) {
        onError(cause instanceof Error ? cause.message : 'Thao tác không thành công.');
      }
      onChanged(conversation.id, 'prefs');
    },
    [onChanged, onError, onPatched, onRemoved],
  );

  const read = useCallback(
    async (conversation: ConnectConversationView) => {
      onPatched?.(conversation.id, { markedUnread: false });
      try {
        await markRead(conversation.id);
      } catch (cause) {
        onError(cause instanceof Error ? cause.message : 'Không đánh dấu đã đọc được.');
      }
      onChanged(conversation.id, 'read');
    },
    [markRead, onChanged, onError, onPatched],
  );

  const menuFor = useCallback(
    (conversation: ConnectConversationView) =>
      customerConversationMenu(conversation, {
        onPrefs: (patch) => void setPrefs(conversation, patch),
        onMarkRead: () => void read(conversation),
        onRename: () => setRenaming(conversation),
        onRenameGroup: () => setRenamingGroup(conversation),
        onConfirm: (kind) => setAsking({ kind, conversation }),
      }),
    [read, setPrefs],
  );

  const run = async (kind: CustomerConfirm, conversation: ConnectConversationView) => {
    if (kind === 'clear') await customerApi.clearHistory(conversation.id);
    else if (kind === 'delete') await customerApi.deleteConversation(conversation.id);
    else if (kind === 'leave') await customerApi.leave(conversation.id);
    else await customerApi.dissolve(conversation.id);
    if (kind === 'delete' || kind === 'leave') onRemoved?.(conversation.id);
    onChanged(conversation.id, kind);
  };

  const dialogs = (
    <>
      {asking ? (
        <DeleteConversationDialog
          title={CUSTOMER_CONFIRM_TEXT[asking.kind].title}
          name={shownTitle(asking.conversation, realNameOf(asking.conversation))}
          description={CUSTOMER_CONFIRM_TEXT[asking.kind].body}
          confirmLabel={CUSTOMER_CONFIRM_TEXT[asking.kind].ok}
          busyLabel={CUSTOMER_CONFIRM_TEXT[asking.kind].busy}
          errorFallback={CUSTOMER_CONFIRM_TEXT[asking.kind].error}
          onConfirm={() => run(asking.kind, asking.conversation)}
          onClose={() => setAsking(null)}
        />
      ) : null}
      {renaming ? (
        <AliasDialog
          realName={realNameOf(renaming)}
          initial={(renaming.alias ?? '').trim()}
          maxLength={CONNECT_ALIAS_MAX_LENGTH}
          description="Chỉ mình bạn thấy tên này trong danh sách trò chuyện. Doanh nghiệp không thấy và tên thật không thay đổi."
          onSave={async (alias) => {
            // Lỗi (quá dài, máy chủ từ chối...) thì hộp giữ nguyên và báo ngay trong hộp; chỉ đổi tên trên dòng khi đã lưu.
            await customerApi.updateConversation(renaming.id, { alias: alias ?? null });
            onPatched?.(renaming.id, { alias });
            onChanged(renaming.id, 'alias');
          }}
          onClose={() => setRenaming(null)}
        />
      ) : null}
      {renamingGroup ? (
        <AliasDialog
          realName={renamingGroup.title ?? ''}
          initial={renamingGroup.title ?? ''}
          title="Đổi tên nhóm"
          description="Mọi thành viên trong nhóm đều thấy tên mới."
          fieldLabel="Tên nhóm"
          clearLabel={null}
          showRealName={false}
          maxLength={120}
          onSave={async (name) => {
            const title = name?.trim();
            if (!title) throw new Error('Tên nhóm không được để trống.');
            await createGroupApi('customer').rename(renamingGroup.id, title);
            onChanged(renamingGroup.id, 'prefs');
          }}
          onClose={() => setRenamingGroup(null)}
        />
      ) : null}
    </>
  );

  return { menuFor, setPrefs, confirm: (kind, conversation) => setAsking({ kind, conversation }), rename: setRenaming, dialogs };
}

/**
 * Nút "Tắt thông báo" có hạn (đầu khung chat, cột thông tin): đang tắt thì bấm là bật lại; chưa tắt thì mở menu 1 giờ / 4 giờ / 8:00 sáng mai / đến khi mở lại.
 * Trả hàm mở (theo phần tử được bấm) và menu để đặt vào cây.
 */
export function useMutePicker(conversation: ConnectConversationView, onPrefs: (patch: UpdateConnectConversationRequest) => void): {
  readonly muted: boolean;
  readonly note: string;
  readonly open: boolean;
  readonly toggle: (anchor: HTMLElement | null) => void;
  readonly menu: ReactNode;
  /** Cùng thao tác dạng một mục của menu "⋯" ở đầu khung chat hẹp: đang tắt thì bật lại; chưa tắt thì menu con chọn thời hạn. */
  readonly item: MenuItemSpec;
} {
  const [point, setPoint] = useState<{ x: number; y: number } | null>(null);
  const muted = isMutedNow(conversation);
  const toggle = (anchor: HTMLElement | null) => {
    if (muted) {
      onPrefs({ muted: false });
      return;
    }
    if (point) {
      setPoint(null);
      return;
    }
    const rect = anchor?.getBoundingClientRect();
    setPoint({ x: (rect?.left ?? 0) + 4, y: (rect?.bottom ?? 0) + 4 });
  };
  const menu = point ? (
    <ConversationMenu
      x={point.x}
      y={point.y}
      label="Tắt thông báo"
      items={MUTE_CHOICES.map((choice) => ({ id: `mute-${choice.id}`, label: choice.label, onSelect: () => onPrefs({ muted: true, mutedUntil: muteUntil(choice.id) }) }))}
      onClose={() => setPoint(null)}
    />
  ) : null;
  const item: MenuItemSpec = muted
    ? { id: 'mute', label: 'Bật thông báo cuộc này', icon: <BellOff size={16} />, note: muteNote(conversation), onSelect: () => onPrefs({ muted: false }) }
    : { id: 'mute', label: 'Tắt thông báo cuộc này', icon: <Bell size={16} />, children: MUTE_CHOICES.map((choice) => ({ id: `mute-${choice.id}`, label: choice.label, onSelect: () => onPrefs({ muted: true, mutedUntil: muteUntil(choice.id) }) })) };
  return { muted, note: muted ? muteNote(conversation) : '', open: point !== null, toggle, menu, item };
}
