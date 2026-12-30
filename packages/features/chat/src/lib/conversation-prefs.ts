import type { ContextMenuItem } from '@enterprise-platform/shared-ui/context-menu';
import { Bell, BellOff, Eraser, EyeOff, Info, LogOut, Mail, MailOpen, Pencil, Pin, PinOff, Trash2, UserPlus, UsersRound, type LucideIcon } from 'lucide-react';
import { createElement } from 'react';

/**
 * Tuỳ chọn riêng của người dùng cho một cuộc trò chuyện (ghim, tắt thông báo có hạn, đánh dấu chưa đọc) và các hàm thuần dùng
 * chung cho chat nội bộ lẫn trao đổi công việc: sắp xếp ghim, tắt thông báo còn hiệu lực hay không, số chưa đọc tính vào tổng.
 */

export type MuteChoiceId = '1h' | '4h' | 'tomorrow' | 'forever';

export interface MuteChoice {
  readonly id: MuteChoiceId;
  readonly label: string;
}

/** Thời hạn "Tắt thông báo" (chuẩn thao tác chat, mục 4): 1 giờ · 4 giờ · Đến 8 giờ sáng · Cho đến khi bật lại. */
export const MUTE_CHOICES: readonly MuteChoice[] = [
  { id: '1h', label: '1 giờ' },
  { id: '4h', label: '4 giờ' },
  { id: 'tomorrow', label: 'Đến 8 giờ sáng' },
  { id: 'forever', label: 'Cho đến khi bật lại' },
];

/** Thời điểm hết tắt thông báo (ISO) của một lựa chọn; `null` là vô thời hạn. */
export function muteUntil(choice: MuteChoiceId, now: Date = new Date()): string | null {
  if (choice === 'forever') return null;
  if (choice === '1h') return new Date(now.getTime() + 3_600_000).toISOString();
  if (choice === '4h') return new Date(now.getTime() + 4 * 3_600_000).toISOString();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 8, 0, 0, 0).toISOString();
}

export interface MuteState {
  readonly muted: boolean;
  readonly mutedUntil?: string | null;
}

/** Còn đang tắt thông báo: đã tắt và (vô thời hạn, hoặc chưa tới `mutedUntil`). Hết hạn là tự bật lại. */
export function isMutedNow(state: MuteState, now: Date = new Date()): boolean {
  if (!state.muted) return false;
  if (!state.mutedUntil) return true;
  return Date.parse(state.mutedUntil) > now.getTime();
}

const two = (value: number) => String(value).padStart(2, '0');

/** Chú thích hạn tắt thông báo: "đến 14:30", "đến 03/12 08:00" (khác ngày) hoặc "vô thời hạn". */
export function muteNote(state: MuteState, now: Date = new Date()): string {
  if (!state.mutedUntil) return 'vô thời hạn';
  const until = new Date(state.mutedUntil);
  const clock = `${two(until.getHours())}:${two(until.getMinutes())}`;
  const sameDay = until.toDateString() === now.toDateString();
  return sameDay ? `đến ${clock}` : `đến ${two(until.getDate())}/${two(until.getMonth() + 1)} ${clock}`;
}

/** Ghim đứng trước; cả hai cùng ghim thì ghim sau đứng trên. Trả 0 khi cùng nhóm ghim (so tiếp theo tiêu chí khác). */
export function comparePinned(a: { readonly pinnedAt?: string | null }, b: { readonly pinnedAt?: string | null }): number {
  if (a.pinnedAt && b.pinnedAt) return b.pinnedAt.localeCompare(a.pinnedAt);
  if (a.pinnedAt) return -1;
  if (b.pinnedAt) return 1;
  return 0;
}

/**
 * Số tin chưa đọc một cuộc đóng góp vào huy hiệu và tổng: cuộc đang tắt thông báo chỉ tính các tin nhắc đích danh (`mentions`: `@tên`,
 * `@all` vẫn vượt qua việc tắt); có tin chưa đọc thì tính theo số tin; không có tin chưa đọc mà người dùng đã "Đánh dấu chưa đọc"
 * thì tính 1.
 */
export function unreadWeight(input: {
  readonly unread: number;
  readonly markedUnread?: boolean;
  readonly muted: boolean;
  readonly mentions?: number;
}): number {
  if (input.muted) return Math.min(input.mentions ?? 0, input.unread);
  if (input.unread > 0) return input.unread;
  return input.markedUnread ? 1 : 0;
}

/** Hiện dấu chưa đọc (đậm tên, chấm hoặc số) cho dòng: có tin chưa đọc hoặc đã đánh dấu thủ công. */
export function showsUnread(input: { readonly unread: number; readonly markedUnread?: boolean }): boolean {
  return input.unread > 0 || Boolean(input.markedUnread);
}

/* ------------------------------ Mục của menu ------------------------------ */

/** Mục menu của chat: chính là mục của menu chuột phải dùng chung toàn ERP. */
export type MenuItemSpec = ContextMenuItem;

export interface ConversationMenuInput {
  readonly pinned: boolean;
  /** Cuộc chung toàn công ty luôn đứng đầu nên không có mục ghim. */
  readonly canPin?: boolean;
  /** Đang có dấu chưa đọc (tin chưa đọc hoặc đánh dấu thủ công): mục đổi thành "Đánh dấu đã đọc". */
  readonly unread: boolean;
  readonly muted: boolean;
  readonly muteNote?: string;
  /** Chỉ chat nội bộ 1-1. */
  readonly canAddToGroup: boolean;
  /** Cuộc chung toàn công ty không xoá được. */
  readonly canDelete: boolean;
  readonly now?: Date;
  /** Nhãn mục xem chi tiết (mặc định "Xem chi tiết"; công việc: "Xem chi tiết công việc"). */
  readonly detailLabel?: string;
  /** Có thì thêm mục "Xem chi tiết" (trao đổi công việc/dự án: mở trang chi tiết) vào nhóm mục riêng, sau "Ẩn trò chuyện". */
  readonly onOpenDetail?: () => void;
  /** Mục riêng của nơi dùng (nhân viên với khách: chuyển phụ trách, chia sẻ, thông tin khách…): sau "Ẩn trò chuyện", trước vạch đỏ. */
  readonly extraItems?: readonly MenuItemSpec[];
  readonly onPin: (pinned: boolean) => void;
  readonly onMarkUnread: (unread: boolean) => void;
  readonly onAddToGroup: () => void;
  /** Có thì thêm mục "Đổi tên gợi nhớ" (chat 1-1 và trao đổi công việc; nhóm và cuộc chung không có). */
  readonly onRename?: () => void;
  /** Có thì thêm mục "Đổi tên nhóm" (chỉ nhóm; mọi thành viên đều thấy tên mới). */
  readonly onRenameGroup?: () => void;
  /** `until` null là vô thời hạn; `unmute` bật lại thông báo. */
  readonly onMute: (until: string | null) => void;
  readonly onUnmute: () => void;
  readonly onHide: () => void;
  readonly onDelete: () => void;
  /** Có thì thêm "Xoá lịch sử trò chuyện" (phía mình) trong nhóm mục nguy hiểm cuối menu. Chat nội bộ đặt mục này ở cột thông tin nên không truyền. */
  readonly onClearHistory?: () => void;
  /** Có thì thêm "Rời nhóm". */
  readonly onLeave?: () => void;
  /** Có thì thêm "Giải tán nhóm" (trưởng nhóm). */
  readonly onDissolve?: () => void;
}

/**
 * Các mục menu MỘT hội thoại trong danh sách (chuẩn thao tác chat, mục 4), dùng chung cho chat nội bộ, trao đổi công việc, hội thoại khách của nhân viên và
 * danh sách của khách: Ghim · Đánh dấu chưa đọc/đã đọc · Đổi tên gợi nhớ (1-1) · Đổi tên nhóm · Thêm vào nhóm · Tắt/Bật thông báo · Ẩn trò chuyện · mục riêng │
 * Xoá lịch sử · Rời nhóm · Giải tán nhóm · Xoá hội thoại (đỏ). Hàm nào vắng thì mục đó ẩn, thứ tự và chữ các mục còn lại không đổi.
 */
export function conversationMenuItems(input: ConversationMenuInput): MenuItemSpec[] {
  const items: MenuItemSpec[] = [];
  if (input.canPin !== false) {
    items.push({ id: 'pin', label: input.pinned ? 'Bỏ ghim hội thoại' : 'Ghim hội thoại', onSelect: () => input.onPin(!input.pinned) });
  }
  items.push(
    {
      id: 'unread',
      label: input.unread ? 'Đánh dấu đã đọc' : 'Đánh dấu chưa đọc',
      onSelect: () => input.onMarkUnread(!input.unread),
    },
  );
  if (input.onRename) items.push({ id: 'rename-alias', label: 'Đổi tên gợi nhớ', onSelect: input.onRename });
  if (input.onRenameGroup) items.push({ id: 'rename-group', label: 'Đổi tên nhóm', onSelect: input.onRenameGroup });
  if (input.canAddToGroup) items.push({ id: 'add-to-group', label: 'Thêm vào nhóm', onSelect: input.onAddToGroup });
  items.push(
    input.muted
      ? { id: 'unmute', label: 'Bật thông báo', note: input.muteNote, onSelect: input.onUnmute }
      : {
          id: 'mute',
          label: 'Tắt thông báo',
          children: MUTE_CHOICES.map((choice) => ({
            id: `mute-${choice.id}`,
            label: choice.label,
            onSelect: () => input.onMute(muteUntil(choice.id, input.now)),
          })),
        },
    { id: 'hide', label: 'Ẩn trò chuyện', onSelect: input.onHide },
  );
  if (input.onOpenDetail) items.push({ id: 'open-detail', label: input.detailLabel ?? 'Xem chi tiết', onSelect: input.onOpenDetail });
  items.push(...(input.extraItems ?? []));
  // Nhóm mục nguy hiểm cuối menu: một vạch ngăn trước mục đầu tiên của nhóm.
  const danger: MenuItemSpec[] = [];
  if (input.onClearHistory) danger.push({ id: 'clear-history', label: 'Xoá lịch sử trò chuyện', danger: true, onSelect: input.onClearHistory });
  if (input.onLeave) danger.push({ id: 'leave', label: 'Rời nhóm', danger: true, onSelect: input.onLeave });
  if (input.onDissolve) danger.push({ id: 'dissolve', label: 'Giải tán nhóm', danger: true, onSelect: input.onDissolve });
  if (input.canDelete) danger.push({ id: 'delete', label: 'Xoá hội thoại', danger: true, onSelect: input.onDelete });
  danger.forEach((item, index) => items.push(index === 0 ? { ...item, separatorBefore: true } : item));
  // Mỗi mục có biểu tượng bên trái như menu tin nhắn (một kiểu menu cho mọi chỗ trong chat); mục riêng tự đặt biểu tượng thì giữ.
  return items.map((item) => (item.icon || !ROW_MENU_ICONS[item.id] ? item : { ...item, icon: createElement(rowIcon(item), { 'aria-hidden': true }) }));
}

const ROW_MENU_ICONS: Readonly<Record<string, LucideIcon>> = {
  pin: Pin,
  unread: Mail,
  'rename-alias': Pencil,
  'rename-group': Pencil,
  'add-to-group': UserPlus,
  mute: BellOff,
  unmute: Bell,
  hide: EyeOff,
  'open-detail': Info,
  'clear-history': Eraser,
  leave: LogOut,
  dissolve: UsersRound,
  delete: Trash2,
};

function rowIcon(item: MenuItemSpec): LucideIcon {
  if (item.id === 'pin' && item.label.startsWith('Bỏ')) return PinOff;
  if (item.id === 'unread' && item.label === 'Đánh dấu đã đọc') return MailOpen;
  return ROW_MENU_ICONS[item.id] as LucideIcon;
}

/* --------------------------- Áp tuỳ chọn tức thì ---------------------------- */

export interface PrefsFields {
  muted: boolean;
  mutedUntil?: string | null;
  pinnedAt?: string | null;
  markedUnread?: boolean;
}

export interface PrefsPatch {
  readonly pinned?: boolean;
  readonly muted?: boolean;
  readonly mutedUntil?: string | null;
  readonly markedUnread?: boolean;
}

/** Áp một thay đổi tuỳ chọn lên dòng (cập nhật lạc quan trước khi máy chủ trả lời); `hidden` do nơi gọi xử lý (bỏ khỏi danh sách). */
export function applyPrefs<T extends PrefsFields>(item: T, patch: PrefsPatch, now: Date = new Date()): T {
  const next: T = { ...item };
  if (patch.pinned !== undefined) next.pinnedAt = patch.pinned ? now.toISOString() : null;
  if (patch.muted !== undefined) {
    next.muted = patch.muted;
    next.mutedUntil = patch.muted ? (patch.mutedUntil ?? null) : null;
  }
  if (patch.markedUnread !== undefined) next.markedUnread = patch.markedUnread;
  return next;
}
