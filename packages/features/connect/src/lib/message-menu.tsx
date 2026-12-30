'use client';

import type { ChatAttachmentView, ChatReaction } from '@enterprise-platform/contracts-chat';
import { DEFAULT_CONNECT_MESSAGE_SETTINGS, recallWindowText, type ConnectMessageView } from '@enterprise-platform/contracts-connect';
import { useMessageActionMenu, type MessageMenuExtraItem } from '@enterprise-platform/feature-chat';
import { useEffect, useMemo, useState } from 'react';
import { messageActionsApi, type MessageActionsApi } from './message-actions-api';

export interface MessageMenuConfig {
  readonly kind: 'customer' | 'staff';
  readonly meId: string;
  /** Nhóm đã giải tán: chỉ còn chuyển tiếp, sao chép, tải xuống, lưu, đánh dấu chưa đọc, xoá chỉ ở phía tôi. */
  readonly readOnly?: boolean;
  readonly canPost: boolean;
  readonly canPin: boolean;
  readonly canForward: boolean;
  readonly pinnedIds: ReadonlySet<string>;
  readonly editWindowMinutes?: number;
  readonly onReply: (message: ConnectMessageView, attachmentId?: string) => void;
  readonly onEdit: (message: ConnectMessageView) => void;
  readonly onForward: (message: ConnectMessageView) => void;
  readonly onPin: (message: ConnectMessageView, pin: boolean) => void;
  readonly onReact: (message: ConnectMessageView, reaction: ChatReaction | null) => void;
  readonly onRecall: (message: ConnectMessageView) => Promise<void>;
  /** Dữ liệu tin đổi (lưu, xoá chỉ ở phía tôi): tải lại trang tin. */
  readonly onChanged: () => void;
  /** Vừa đánh dấu chưa đọc từ một tin (nơi dùng có thể đóng khung chat để dấu chưa đọc còn đó). */
  readonly onMarkedUnread?: (message: ConnectMessageView, unreadCount: number) => void;
  readonly onError: (text: string) => void;
  readonly onNotice?: (text: string) => void;
  /** Mục "Nhắc hẹn" về tin (khung chat có nhắc hẹn). */
  readonly onRemind?: (message: ConnectMessageView) => void;
  /** Thay API (kiểm thử). */
  readonly api?: MessageActionsApi;
  /** Mục riêng theo từng tin (vd. "Biến thành…" của W5, "Gỡ tin" của kiểm duyệt ở khung chat nhân viên). */
  readonly extraItems?: (message: ConnectMessageView) => readonly MessageMenuExtraItem[];
  /** Tải MỘT tệp của tin về máy; có thì menu có "Tải xuống" / "Tải xuống tất cả (n tệp)" (từng tệp một, như chat nội bộ). */
  readonly onDownloadAttachment?: (attachment: ChatAttachmentView) => Promise<void>;
  /** Nhóm: đặt một ảnh của tin làm ảnh nhóm (người được đổi ảnh nhóm). */
  readonly onSetGroupAvatar?: (message: ConnectMessageView, attachment: ChatAttachmentView) => void;
}

/**
 * Menu thao tác tin của MỘT khung chat Connect (hai phía): chính là menu dùng chung của feature-chat (`useMessageActionMenu`, cùng mục, cùng chữ, cùng thứ
 * tự với chat nội bộ), cộng phần riêng của Connect: lưu, xoá chỉ ở phía tôi, chưa đọc gọi API thao tác tin của Connect; thời hạn thu hồi đọc từ
 * `GET chat/message-settings` (lỗi thì dùng mặc định 15 phút; máy chủ luôn kiểm lại).
 */
export function useConnectMessageMenu(config: MessageMenuConfig) {
  const api = useMemo(() => config.api ?? messageActionsApi(config.kind), [config.api, config.kind]);
  const [recall, setRecall] = useState<{ windowMinutes: number; late: boolean }>({ windowMinutes: DEFAULT_CONNECT_MESSAGE_SETTINGS.recallWindowMinutes, late: false });
  useEffect(() => {
    let alive = true;
    void Promise.resolve()
      .then(() => api.settings())
      .then((value) => {
        if (alive && value) setRecall({ windowMinutes: value.recallWindowMinutes, late: 'canRecallLate' in value ? value.canRecallLate : false });
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [api]);

  const menu = useMessageActionMenu<ConnectMessageView>({
    meId: config.meId,
    readOnly: config.readOnly,
    canPost: config.canPost,
    isPinned: (message) => config.pinnedIds.has(message.id),
    editWindowMinutes: config.editWindowMinutes,
    recallWindowMinutes: recall.windowMinutes,
    canRecallLate: recall.late,
    recallNote: recallWindowText(recall.windowMinutes),
    onReact: config.onReact,
    onReply: config.onReply,
    ...(config.canForward ? { onForward: config.onForward } : {}),
    onCopy: (message) => void navigator.clipboard?.writeText(message.body).catch(() => undefined),
    ...(config.onDownloadAttachment ? { onDownloadAttachment: config.onDownloadAttachment } : {}),
    ...(config.canPin ? { onPin: config.onPin } : {}),
    onSave: async (message, saved) => {
      await api.save(message.id, saved);
      config.onChanged();
    },
    ...(config.onRemind ? { onRemind: config.onRemind } : {}),
    onMarkUnread: async (message) => {
      const result = await api.markUnread(message.id);
      config.onMarkedUnread?.(message, result.unreadCount);
    },
    onEdit: config.onEdit,
    ...(config.onSetGroupAvatar ? { onSetGroupAvatar: config.onSetGroupAvatar } : {}),
    ...(config.extraItems ? { extraItems: config.extraItems } : {}),
    onRecall: config.onRecall,
    onHide: async (message) => {
      await api.hide(message.id);
      config.onChanged();
    },
    onError: config.onError,
    ...(config.onNotice ? { onNotice: config.onNotice } : {}),
  });
  return {
    open: menu.open,
    close: menu.close,
    /** Thời hạn thu hồi hiện hành (phút; 0 = không giới hạn) và có quyền thu hồi quá hạn không. */
    recall,
    element: menu.element,
  };
}
