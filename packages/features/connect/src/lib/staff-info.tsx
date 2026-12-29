'use client';

import type { ChatPinnedMessageView } from '@enterprise-platform/contracts-chat';
import type { ConnectLabel, ConnectStaffCapabilities, CustomerShare, InternalNote, ShareLevel, StaffConversation, StaffCustomer } from '@enterprise-platform/contracts-connect';
import {
  AliasDialog,
  ChatInfoChip,
  ChatInfoChips,
  ChatInfoDangerButton,
  ChatInfoDangerZone,
  ChatInfoField,
  ChatInfoFields,
  ChatInfoHero,
  ChatInfoList,
  ChatInfoPanel,
  ChatInfoQuick,
  ChatInfoQuickRow,
  ChatInfoRow,
  ChatInfoSection,
  ConversationAvatar,
  ConversationMenu,
  DeleteConversationDialog,
  isMutedNow,
  MUTE_CHOICES,
  muteNote,
  muteUntil,
} from '@enterprise-platform/feature-chat';
import { SearchableSelect, toast } from '@enterprise-platform/shared-ui';
import { AlarmClock, ArrowRightLeft, Bell, BellOff, Copy, Eye, EyeOff, History, KeyRound, Link2, Lock, LockOpen, LogOut, Pencil, Pin, PinOff, Plus, Search, Trash2, UserPlus, UsersRound, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useGroupAvatar } from './customer-avatars';
import { staffApi, type ConnectBackend } from './connect-api';
import styles from './connect.module.css';
import { connectDisplayName, connectRealName } from './display-name';
import { GroupPanel } from './group-panel';
import { ErpProfileSection } from './erp-profile';
import { ConnectCallHistory } from './call/connect-call-history';
import { GroupW3Sections, inviteTraceLine, StaffInvitePending, useStaffInviteTrace } from './group-w3-sections';
import { AddCustomersDialog, StaffGroupLinks } from './staff-group-manage';

import { SharedSections } from './shared-sections';
import { GroupDialog, PersonPicker, ReentryDialog, ResendDialog, SHARE_LABELS } from './staff-contact';
import { ConnectIcon } from './connect-icon';
import { ConnectLogsDialog, ReasonDialog } from './moderation';
import { Avatar, copyText, maskPhone } from './ui-parts';
import ui from './ui.module.css';
import { WorkTicketSection } from './work/work-ticket';

/** Một nhóm khách mà mình và khách này cùng ở (mục "Nhóm chung" của 1-1). */
export interface CommonGroup {
  readonly id: string;
  readonly title: string;
  readonly memberCount: number;
}

type Access = Awaited<ReturnType<typeof staffApi.access>>;

/** Báo ngắn "đã xong" ở góc màn hình (Toaster của ERP); không có Toaster thì bỏ qua. */
function notifyDone(message: string): void {
  try {
    toast.success(message);
  } catch {
    /* bỏ qua */
  }
}

/** Kênh khách đang dùng (dòng phụ dưới tên): app, trình duyệt, chưa vào (khách tạo sẵn chưa mở link). */
function reachText(conversation: StaffConversation): string {
  const c = conversation.customer;
  if (!c) return 'Khách hàng';
  if (c.pending) return 'Khách hàng · Chưa mở link';
  if (c.reach.app) return 'Khách hàng · Đã kết nối app';
  if (c.reach.browser) return 'Khách hàng · Trình duyệt';
  return 'Khách hàng · Chưa bật thông báo';
}

const smallIcon = { width: 26, height: 26 } as const;
const tagButton = { width: 16, height: 16 } as const;

/** Khách đã có TÀI KHOẢN đăng nhập dùng chung (SĐT + mật khẩu) chưa; máy chủ cũ không gửi trường này thì không biết (undefined, ẩn dòng). */
function customerHasPassword(customer: StaffCustomer): boolean | undefined {
  const value = (customer as StaffCustomer & { readonly hasPassword?: boolean }).hasPassword;
  return typeof value === 'boolean' ? value : undefined;
}

/** Chữ gợi ý (rê chuột) của nút "Giao trao đổi". */
export const SHARE_CHAT_HINT = 'Thêm đồng nghiệp cùng trả lời khách';
/** Chữ gợi ý (rê chuột) của nút "Cấp lại link vào": khách mất phiên, đổi máy, quên mật khẩu. */
export const REENTRY_HINT = 'Link vào lại 1 lần, cả khi quên mật khẩu';

type Confirm = 'clear' | 'leave' | 'dissolve';

/**
 * Nút link cho khách (dùng chung cho cột thông tin và đầu khung chat khách trong danh sách Tin nhắn, để hai nơi cùng luật):
 *  - "Gửi lại link": khách mời CHƯA mở link (khách tạm, đang hoạt động), người có quyền mời khách và được quản lý khách này;
 *  - "Cấp lại link vào": khách ĐÃ vào nhưng mất phiên/đổi máy (link 1 lần, vào lại đúng tài khoản cũ).
 * Quyền thật kiểm ở API.
 */
export function customerLinkActions(conversation: Pick<StaffConversation, 'kind' | 'customer'>, caps: Pick<ConnectStaffCapabilities, 'canInvite'>, canShare: boolean): { resend: boolean; reentry: boolean } {
  const c = conversation.customer;
  if (conversation.kind !== 'direct' || !c || c.status !== 'active') return { resend: false, reentry: false };
  return { resend: Boolean(caps.canInvite && c.verification === 'guest' && c.pending && canShare), reentry: !c.pending };
}

/**
 * Cột thông tin khách (chỉ nhân viên), dựng bằng khối giao diện của cột "Thông tin hội thoại" chat nội bộ (`ChatInfo*` của feature-chat) để hai bên giống nhau:
 * phần đầu (ảnh, tên, kênh, hàng nút nhanh), mục "Thông tin khách" (SĐT che, đăng nhập, phụ trách, cùng xem, chia sẻ, nhãn, người mời), "Hồ sơ ERP" (chỉ khi có gì để
 * xem/làm), "Ghi chú nội bộ", "Lịch sử gọi" (thu gọn), nhóm (thành viên + menu ⋯, thiết lập, ghi chú, bình chọn), Ảnh/Video, Tệp, Liên kết và nút nguy hiểm ở cuối.
 * Chỉ nhãn ngắn, không câu giải thích. Nút nào không được phép thì ẩn; quyền thật kiểm ở API.
 */
export function StaffInfo({ conversation, caps, meId, meName, labels, backend, onChanged, onOpen, onClose, onLeft, onCleared, className, onOpenCrmBoard, pins, onJumpToMessage, onUnpin, onSearch, onOpenReminders, onHidden, commonGroups }: {
  readonly conversation: StaffConversation;
  readonly caps: ConnectStaffCapabilities;
  readonly meId: string;
  readonly meName?: string;
  readonly labels: readonly ConnectLabel[];
  readonly backend: ConnectBackend;
  readonly onChanged: () => void;
  readonly onOpen: (conversationId: string) => void;
  readonly onClose?: () => void;
  /** Đã rời nhóm: nơi dùng đóng hội thoại này (vắng thì chỉ tải lại). */
  readonly onLeft?: () => void;
  /** Đã xoá lịch sử phía mình: nơi dùng tải lại khung chat (dải tin trống). */
  readonly onCleared?: () => void;
  /** Lớp thêm cho cột (vd. ngăn trượt đè lên khung chat khách trong danh sách Tin nhắn). */
  readonly className?: string;
  /** Mở bảng điều khiển đa đơn (màn 28) của khách hàng CRM; vắng thì mở trang `/customers?crm=`. */
  readonly onOpenCrmBoard?: (crmCustomerId: string) => void;
  /** Tin đang ghim của hội thoại (mục "Tin đã ghim"); vắng thì không có mục. */
  readonly pins?: readonly ChatPinnedMessageView[];
  /** Tới một tin trong khung (tin ghim; "Xem tin nhắn gốc" của ảnh/tệp/link đã chia sẻ kèm `attachmentId`). */
  readonly onJumpToMessage?: (messageId: string, attachmentId?: string) => void;
  /** Bỏ ghim (khi được ghim tin); vắng thì không có nút bỏ ghim. */
  readonly onUnpin?: (messageId: string) => void;
  /** "Tìm tin nhắn" ở hàng nút nhanh. */
  readonly onSearch?: () => void;
  /** Mở danh sách nhắc hẹn của khung chat. */
  readonly onOpenReminders?: () => void;
  /** Đã ẩn trò chuyện: nơi dùng đóng khung chat. */
  readonly onHidden?: () => void;
  /** 1-1: các nhóm khách mình và khách cùng ở; vắng thì không có mục. */
  readonly commonGroups?: readonly CommonGroup[];
}) {
  const customer = conversation.customer;
  const [access, setAccess] = useState<Access>();
  const [notes, setNotes] = useState<InternalNote[]>([]);
  const [noteDraft, setNoteDraft] = useState('');
  const [showPhone, setShowPhone] = useState(false);
  const [picker, setPicker] = useState<'owner' | 'colleague'>();
  const [grouping, setGrouping] = useState(false);
  const [resend, setResend] = useState(false);
  const [reentry, setReentry] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [confirm, setConfirm] = useState<Confirm>();
  const [moderating, setModerating] = useState<'blocked' | 'active'>();
  const [logs, setLogs] = useState(false);
  const [error, setError] = useState<string>();
  const [muteMenu, setMuteMenu] = useState<{ x: number; y: number } | null>(null);
  const [addMenu, setAddMenu] = useState<{ x: number; y: number } | null>(null);
  const [adding, setAdding] = useState<'customer' | 'staff'>();
  const muteButton = useRef<HTMLSpanElement>(null);
  const addButton = useRef<HTMLSpanElement>(null);
  const direct = conversation.kind === 'direct' && customer !== null;
  const group = conversation.kind === 'group';
  const dissolved = Boolean(conversation.dissolvedAt);

  const customerId = direct ? (customer?.id ?? null) : null;
  const loadAccess = useCallback(() => {
    if (!customerId) return;
    void staffApi.access(customerId).then(setAccess).catch(() => setAccess(undefined));
  }, [customerId]);
  // Chỉ tải lại khi đổi hội thoại (danh sách tải lại định kỳ không làm cột thông tin nháy).
  useEffect(() => {
    setShowPhone(false);
    setAccess(undefined);
    loadAccess();
    if (caps.canManage) staffApi.notes(conversation.id).then(setNotes).catch(() => setNotes([]));
    else setNotes([]);
  }, [conversation.id, caps.canManage, loadAccess]);

  const act = (work: Promise<unknown>) => work.then(() => { setError(undefined); loadAccess(); onChanged(); }).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Thao tác không thành công.'));
  const canShare = access?.canShare ?? customer?.canShare ?? false;
  const title = connectDisplayName(conversation);
  const realName = connectRealName(conversation);
  const links = customerLinkActions(conversation, caps, canShare);
  const canResend = links.resend;
  const canReentry = links.reentry;
  // "Giao trao đổi" (thêm đồng nghiệp cùng xem/trả lời): người phụ trách/quản lý hộp thư/xem tất cả, hoặc người đã là thành viên hội thoại (như API).
  const canInviteColleague = direct && (canShare || Boolean(access?.colleagues.some((c) => c.userId.toLowerCase() === meId.toLowerCase())));
  // "Chuyển phụ trách": như API (người được chia sẻ; khách chưa ai nhận thì người giữ Hộp thư chung giao được).
  const canAssign = direct && (canShare || (!conversation.assignedUserId && caps.canManageSharedInbox));
  const canGroup = direct && Boolean(customer && customer.status === 'active' && caps.canManageGroups);
  const quick = canInviteColleague || canAssign || canGroup || canResend || canReentry;
  // Nhóm: rời nhóm khi còn là thành viên; trưởng nhóm có thêm "Giải tán nhóm"; link tham gia cho người tạo được lời mời (trưởng/phó hoặc quản lý nhóm khách).
  const member = conversation.myRole !== null && conversation.myRole !== undefined;
  const canLinks = group && !dissolved && caps.canInvite && (caps.canManageGroups || conversation.myRole === 'owner' || conversation.myRole === 'deputy');
  const hasPassword = direct && customer ? customerHasPassword(customer) : undefined;
  const invite = useStaffInviteTrace(direct ? customerId : null);
  const invitedBy = invite.trace ? inviteTraceLine(invite.trace) : null;
  const groupSrc = useGroupAvatar(conversation.id, group && Boolean(conversation.avatarVersion), conversation.avatarVersion, 'staff');
  // Hàng nút nhanh như chat nội bộ: tắt thông báo có hạn, ghim hội thoại, (nhóm) thêm thành viên, tìm tin nhắn.
  const muted = isMutedNow({ muted: conversation.muted, mutedUntil: conversation.mutedUntil ?? null });
  const pinnedConversation = Boolean(conversation.pinnedAt);
  const setPrefs = (patch: Parameters<typeof staffApi.updateConversation>[1]) => void act(staffApi.updateConversation(conversation.id, patch));
  const openAt = (ref: { current: HTMLSpanElement | null }) => {
    const rect = ref.current?.firstElementChild?.getBoundingClientRect();
    return { x: (rect?.left ?? 0) + 4, y: (rect?.bottom ?? 0) + 4 };
  };
  const canAddMembers = group && !dissolved && caps.canManageGroups;
  const personName = (id: string) => (id === meId ? 'Bạn' : (conversation.people.find((p) => p.id === id)?.displayName ?? 'Người dùng'));
  const openDirect = (customerUserId: string) => void staffApi.openDirect(customerUserId).then((c) => { onOpen(c.id); onChanged(); }).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không nhắn riêng được.'));

  return (
    <ChatInfoPanel title={group ? 'Thông tin nhóm' : 'Thông tin khách'} className={className ? `${ui.info} ${className}` : ui.info} onClose={onClose}>
      <ChatInfoHero
        avatar={group && !groupSrc ? <ConversationAvatar conversation={{ id: conversation.id, kind: 'group', peerUserId: null, avatarVersion: null }} size={64} /> : <Avatar seed={customer?.id ?? conversation.id} name={realName ?? title} src={groupSrc} size={64} />}
        title={<span title={realName ? `${title} (${realName})` : title}>{title}</span>}
        subtitle={direct ? (realName ? `${realName} · ${reachText(conversation)}` : reachText(conversation)) : dissolved ? 'Nhóm khách · Đã giải tán' : `Nhóm khách · ${conversation.memberCount} thành viên`}
      >
        {direct ? (
          <ChatInfoChips>
            <ChatInfoChip icon={<Pencil size={14} aria-hidden="true" />} title="Chỉ mình bạn thấy" onClick={() => setRenaming(true)}>
              Đổi tên gợi nhớ
            </ChatInfoChip>
          </ChatInfoChips>
        ) : null}
        <ChatInfoQuickRow label="Thao tác nhanh">
          <span ref={muteButton} style={{ display: 'contents' }}>
            <ChatInfoQuick
              icon={muted ? <BellOff /> : <Bell />}
              pressed={muted}
              title={muted ? `Đang tắt thông báo ${muteNote({ muted: conversation.muted, mutedUntil: conversation.mutedUntil ?? null })}` : undefined}
              onClick={() => (muted ? setPrefs({ muted: false }) : setMuteMenu(muteMenu ? null : openAt(muteButton)))}
            >
              {muted ? 'Bật thông báo' : 'Tắt thông báo'}
            </ChatInfoQuick>
          </span>
          <ChatInfoQuick icon={pinnedConversation ? <PinOff /> : <Pin />} pressed={pinnedConversation} onClick={() => setPrefs({ pinned: !pinnedConversation })}>
            {pinnedConversation ? 'Bỏ ghim hội thoại' : 'Ghim hội thoại'}
          </ChatInfoQuick>
          {canAddMembers ? (
            <span ref={addButton} style={{ display: 'contents' }}>
              <ChatInfoQuick icon={<UserPlus />} onClick={() => setAddMenu(addMenu ? null : openAt(addButton))}>
                Thêm thành viên
              </ChatInfoQuick>
            </span>
          ) : null}
          {onSearch ? (
            <ChatInfoQuick icon={<Search />} onClick={onSearch}>
              Tìm tin nhắn
            </ChatInfoQuick>
          ) : null}
          {onOpenReminders ? (
            <ChatInfoQuick icon={<AlarmClock />} onClick={onOpenReminders}>
              Nhắc hẹn
            </ChatInfoQuick>
          ) : null}
        </ChatInfoQuickRow>
        {quick ? (
          <ChatInfoQuickRow label="Thao tác với khách">
            {canInviteColleague ? (
              <ChatInfoQuick icon={<ConnectIcon slot="connect.action.handover" icon={UserPlus} />} title={SHARE_CHAT_HINT} onClick={() => setPicker('colleague')}>
                Giao trao đổi
              </ChatInfoQuick>
            ) : null}
            {canAssign ? (
              <ChatInfoQuick icon={<ConnectIcon slot="connect.action.transfer" icon={ArrowRightLeft} />} onClick={() => setPicker('owner')}>
                {conversation.assignedUserId ? 'Chuyển phụ trách' : 'Giao phụ trách'}
              </ChatInfoQuick>
            ) : null}
            {canGroup ? (
              <ChatInfoQuick icon={<ConnectIcon slot="connect.action.create-group" icon={UsersRound} />} onClick={() => setGrouping(true)}>
                Tạo nhóm
              </ChatInfoQuick>
            ) : null}
            {canResend ? (
              <ChatInfoQuick icon={<Link2 />} onClick={() => setResend(true)}>
                Gửi lại link
              </ChatInfoQuick>
            ) : null}
            {canReentry ? (
              <ChatInfoQuick icon={<ConnectIcon slot="connect.action.relink" icon={KeyRound} />} title={REENTRY_HINT} onClick={() => setReentry(true)}>
                Cấp lại link
              </ChatInfoQuick>
            ) : null}
          </ChatInfoQuickRow>
        ) : null}
      </ChatInfoHero>

      {error ? <p className={ui.err} role="alert" style={{ margin: '8px 14px 0' }}>{error}</p> : null}

      {direct && customer ? (
        <ChatInfoSection title="Thông tin khách">
          <ChatInfoFields>
            <ChatInfoField label="Điện thoại">
              {customer.phone ? (
                <>
                  <span title={customer.phoneVerified ? undefined : 'Chưa xác minh'}>{showPhone ? customer.phone : maskPhone(customer.phone)}</span>
                  {!showPhone ? (
                    <button type="button" className={`${ui.icon} ${ui.iconMuted}`} style={smallIcon} aria-label="Hiện số" title="Hiện số" onClick={() => setShowPhone(true)}><Eye size={14} /></button>
                  ) : (
                    <button type="button" className={`${ui.icon} ${ui.iconMuted}`} style={smallIcon} aria-label="Sao chép số" title="Sao chép số" onClick={() => void copyText(customer.phone)}><Copy size={14} /></button>
                  )}
                </>
              ) : <span className={ui.muted}>Chưa có</span>}
            </ChatInfoField>
            {hasPassword !== undefined ? (
              <ChatInfoField label="Đăng nhập">
                <span>{hasPassword ? 'Có tài khoản' : 'Chưa có tài khoản'}</span>
              </ChatInfoField>
            ) : null}
            <ChatInfoField label="Phụ trách">
              <span>{conversation.assignedName ?? 'Chưa ai nhận'}</span>
              {canAssign ? <button type="button" className={ui.link} onClick={() => setPicker('owner')}>Đổi</button> : null}
            </ChatInfoField>
            <ChatInfoField label="Cùng xem">
              {access && (access.colleagues.length > 0 || access.shares.length > 0) ? (
                <>
                  {access.colleagues.filter((c) => c.userId !== conversation.assignedUserId).map((c) => (
                    <span key={c.userId} className={ui.tag}>{c.name}{canShare || c.userId === meId ? <button type="button" className={ui.tool} style={tagButton} aria-label={`Bớt ${c.name}`} onClick={() => void act(staffApi.removeColleague(conversation.id, c.userId))}><X size={11} /></button> : null}</span>
                  ))}
                  {access.shares.map((s: CustomerShare) => (
                    <span key={s.id} className={ui.tag} title={s.note ?? undefined}>{s.granteeType === 'unit' ? 'Đơn vị ' : ''}{s.granteeName}{canShare ? <button type="button" className={ui.tool} style={tagButton} aria-label={`Thu hồi ${s.granteeName}`} onClick={() => void act(staffApi.unshare(customer.id, s.id))}><X size={11} /></button> : null}</span>
                  ))}
                </>
              ) : <span className={ui.muted}>Chưa có</span>}
              {canInviteColleague ? <button type="button" className={ui.link} aria-label="Thêm người cùng xem" title="Thêm người cùng xem" onClick={() => setPicker('colleague')}><Plus size={13} /></button> : null}
            </ChatInfoField>
            <ChatInfoField label="Chia sẻ">
              {canShare && access ? (
                <div style={{ flex: 1, minWidth: 0 }}>
                  <SearchableSelect
                    options={(Object.keys(SHARE_LABELS) as ShareLevel[]).map((level) => ({ value: level, label: SHARE_LABELS[level].label }))}
                    value={access.shareLevel}
                    clearable={false}
                    searchInDropdown
                    hideDropdownSearch
                    height={30}
                    dropdownMinWidth={160}
                    onChange={(level) => { if (level && level !== access.shareLevel) void act(staffApi.setShareLevel(customer.id, level as ShareLevel)); }}
                  />
                </div>
              ) : <span>{SHARE_LABELS[customer.shareLevel].label}</span>}
            </ChatInfoField>
            {labels.length > 0 ? (
              <ChatInfoField label="Nhãn">
                {(caps.canManage ? labels : conversation.labels).map((l) => {
                  const on = conversation.labels.some((x) => x.id === l.id);
                  return caps.canManage
                    ? <button key={l.id} type="button" className={`${ui.tag} ${on ? ui.tagOn : ''}`} style={on ? { borderColor: l.color, color: `color-mix(in srgb, ${l.color} 62%, #000)` } : undefined} aria-pressed={on} onClick={() => void act(staffApi.setLabels(conversation.id, on ? conversation.labels.filter((x) => x.id !== l.id).map((x) => x.id) : [...conversation.labels.map((x) => x.id), l.id]))}>{l.name}</button>
                    : <span key={l.id} className={ui.tag}>{l.name}</span>;
                })}
              </ChatInfoField>
            ) : null}
            {customer.status === 'blocked' ? (
              <ChatInfoField label="Trạng thái">
                <span className={ui.danger}>Đã khoá</span>
              </ChatInfoField>
            ) : null}
            {caps.canModerate ? (
              <ChatInfoField label="Nhật ký">
                <button type="button" className={ui.link} onClick={() => setLogs(true)} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <ConnectIcon slot="connect.access-log" icon={History} size={14} />
                  Truy cập
                </button>
              </ChatInfoField>
            ) : null}
            {invitedBy ? (
              <ChatInfoField label="Người mời">
                <span>{invitedBy}</span>
              </ChatInfoField>
            ) : null}
            {invite.trace && invite.trace.invited.length > 0 ? (
              <ChatInfoField label="Đã mời">
                <span>{invite.trace.invited.map((i) => `${i.displayName}${i.pending ? ' (chờ duyệt)' : ''}`).join(', ')}</span>
              </ChatInfoField>
            ) : null}
          </ChatInfoFields>
          <StaffInvitePending trace={invite.trace} onDecided={() => { invite.reload(); onChanged(); }} />
        </ChatInfoSection>
      ) : null}

      {/* Hồ sơ ERP (mẫu màn 7): khách hàng CRM đã gắn hoặc nút gắn (người có quyền), kèm bản ghi tạo từ chat + "Tạo ticket từ chat" (W5).
          Không có gì để xem/làm thì khối không hiện, chỉ còn mục ticket (tự ẩn khi trống). */}
      {direct && customer ? (
        <ErpProfileSection
          customerId={customer.id}
          conversationId={conversation.id}
          onOpenBoard={onOpenCrmBoard}
          onChanged={onChanged}
          extra={<WorkTicketSection bare conversationId={conversation.id} onOpenConversation={onOpen} />}
          fallback={<WorkTicketSection conversationId={conversation.id} onOpenConversation={onOpen} />}
        />
      ) : null}

      {group ? (
        <>
          <ChatInfoSection title="Nhóm">
            <div className={styles.vars} style={{ display: 'grid', gap: 10 }}>
              <GroupPanel kind="staff" conversationId={conversation.id} meId={meId} people={conversation.people} backend={backend} onChanged={onChanged} manageMembers={caps.canManageGroups && !dissolved} onMessage={openDirect} />
            </div>
          </ChatInfoSection>
          <ChatInfoSection title="Mời, thành viên, sự kiện">
            <GroupW3Sections side="staff" conversation={conversation} meId={meId} meName={conversation.people.find((p) => p.id === meId)?.displayName ?? 'Bạn'} portalOrigin={caps.portalOrigin} onChanged={onChanged} />
          </ChatInfoSection>
          {canLinks ? (
            <ChatInfoSection title="Link tham gia nhóm">
              <StaffGroupLinks conversationId={conversation.id} caps={caps} />
            </ChatInfoSection>
          ) : null}
          <WorkTicketSection conversationId={conversation.id} onOpenConversation={onOpen} />
        </>
      ) : null}

      {caps.canManage ? (
        <ChatInfoSection title="Ghi chú nội bộ">
          {notes.map((n) => <div key={n.id} className={ui.noteItem}><span>{n.body}</span><span className={ui.noteMeta}>{n.authorName} · {new Date(n.createdAt).toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</span></div>)}
          <textarea className={ui.input} rows={2} style={{ minHeight: 48 }} aria-label="Ghi chú nội bộ" placeholder="Ghi chú nội bộ, khách không thấy" value={noteDraft} onChange={(e) => setNoteDraft(e.target.value)} />
          {noteDraft.trim() ? <button type="button" className={`${ui.btn} ${ui.sm}`} style={{ justifySelf: 'start', alignSelf: 'flex-start' }} onClick={() => void staffApi.addNote(conversation.id, noteDraft.trim()).then((n) => { setNotes([n, ...notes]); setNoteDraft(''); }).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không lưu được.'))}>Lưu</button> : null}
        </ChatInfoSection>
      ) : null}

      <ChatInfoSection title="Lịch sử gọi" defaultOpen={false}>
        <ConnectCallHistory {...(direct && customer ? { customerId: customer.id } : { conversationId: conversation.id })} compact />
      </ChatInfoSection>

      {pins && pins.length > 0 ? (
        <ChatInfoSection title={`Tin đã ghim (${pins.length})`}>
          <ChatInfoList>
            {pins.map((pin) => (
              <ChatInfoRow
                key={pin.message.id}
                icon={<Pin />}
                title={
                  <button type="button" className={ui.link} style={{ padding: 0, textAlign: 'left', overflowWrap: 'anywhere' }} onClick={() => onJumpToMessage?.(pin.message.id)}>
                    {pin.message.body || (pin.message.attachments.length > 0 ? 'Tệp đính kèm' : 'Tin nhắn')}
                  </button>
                }
                meta={personName(pin.message.senderId)}
                trailing={
                  onUnpin ? (
                    <button type="button" className={`${ui.icon} ${ui.iconMuted}`} style={smallIcon} aria-label="Bỏ ghim" title="Bỏ ghim" onClick={() => onUnpin(pin.message.id)}>
                      <PinOff size={14} />
                    </button>
                  ) : null
                }
              />
            ))}
          </ChatInfoList>
        </ChatInfoSection>
      ) : null}

      {direct && commonGroups ? (
        <ChatInfoSection title={`Nhóm chung (${commonGroups.length})`} defaultOpen={commonGroups.length > 0}>
          {commonGroups.length > 0 ? (
            <ChatInfoList>
              {commonGroups.map((g) => (
                <ChatInfoRow key={g.id} icon={<UsersRound />} title={g.title} meta={`${g.memberCount} thành viên`} onClick={() => onOpen(g.id)} />
              ))}
            </ChatInfoList>
          ) : (
            <p className={ui.muted} style={{ margin: 0, fontSize: 12.5 }}>Chưa có nhóm chung</p>
          )}
        </ChatInfoSection>
      ) : null}

      <SharedSections backend={backend} conversationId={conversation.id} {...(onJumpToMessage ? { onShowMessage: onJumpToMessage } : {})} />

      {onHidden ? (
        <ChatInfoList>
          <ChatInfoRow icon={<EyeOff />} title="Ẩn trò chuyện" onClick={() => void staffApi.updateConversation(conversation.id, { hidden: true }).then(() => { onChanged(); onHidden(); notifyDone('Đã ẩn trò chuyện'); }).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không ẩn được.'))} />
        </ChatInfoList>
      ) : null}

      <ChatInfoDangerZone>
        <ChatInfoDangerButton icon={<Trash2 size={16} aria-hidden="true" />} onClick={() => setConfirm('clear')}>
          Xoá lịch sử trò chuyện
        </ChatInfoDangerButton>
        {group && member && !dissolved ? (
          <ChatInfoDangerButton icon={<LogOut size={16} aria-hidden="true" />} onClick={() => setConfirm('leave')}>
            Rời nhóm
          </ChatInfoDangerButton>
        ) : null}
        {group && conversation.myRole === 'owner' && !dissolved ? (
          <ChatInfoDangerButton icon={<Trash2 size={16} aria-hidden="true" />} onClick={() => setConfirm('dissolve')}>
            Giải tán nhóm
          </ChatInfoDangerButton>
        ) : null}
        {direct && customer && caps.canModerate ? (
          customer.status === 'blocked' ? (
            <ChatInfoDangerButton icon={<ConnectIcon slot="connect.moderate.unlock" icon={LockOpen} />} onClick={() => setModerating('active')}>
              Mở khoá
            </ChatInfoDangerButton>
          ) : (
            <ChatInfoDangerButton icon={<ConnectIcon slot="connect.moderate.lock" icon={Lock} />} onClick={() => setModerating('blocked')}>
              Khoá tài khoản
            </ChatInfoDangerButton>
          )
        ) : null}
      </ChatInfoDangerZone>

      {muteMenu ? (
        <ConversationMenu
          x={muteMenu.x}
          y={muteMenu.y}
          label="Tắt thông báo"
          items={MUTE_CHOICES.map((choice) => ({ id: `mute-${choice.id}`, label: choice.label, onSelect: () => setPrefs({ muted: true, mutedUntil: muteUntil(choice.id) }) }))}
          onClose={() => setMuteMenu(null)}
        />
      ) : null}
      {addMenu ? (
        <ConversationMenu
          x={addMenu.x}
          y={addMenu.y}
          label="Thêm thành viên"
          items={[
            { id: 'add-customer', label: 'Thêm khách', onSelect: () => setAdding('customer') },
            { id: 'add-staff', label: 'Thêm đồng nghiệp', onSelect: () => setAdding('staff') },
          ]}
          onClose={() => setAddMenu(null)}
        />
      ) : null}
      {adding === 'customer' ? (
        <AddCustomersDialog
          exclude={conversation.people.filter((p) => p.type === 'customer').map((p) => p.id)}
          onConfirm={(ids) => staffApi.updateGroupMembers(conversation.id, { addCustomerIds: ids }).then(() => { onChanged(); notifyDone('Đã thêm vào nhóm'); })}
          onClose={() => setAdding(undefined)}
        />
      ) : null}
      {adding === 'staff' ? (
        <PersonPicker
          meId={meId}
          title="Thêm đồng nghiệp vào nhóm"
          multi
          confirmLabel="Thêm"
          exclude={conversation.people.filter((p) => p.type === 'staff').map((p) => p.id)}
          onConfirm={(ids) => staffApi.updateGroupMembers(conversation.id, { addStaffUserIds: ids }).then(() => { onChanged(); notifyDone('Đã thêm vào nhóm'); })}
          onClose={() => setAdding(undefined)}
        />
      ) : null}
      {moderating && customer ? (
        <ReasonDialog
          title={moderating === 'blocked' ? 'Khoá tài khoản' : 'Mở khoá'}
          confirm={moderating === 'blocked' ? 'Khoá' : 'Mở khoá'}
          danger={moderating === 'blocked'}
          onClose={() => setModerating(undefined)}
          onSubmit={(reason) => staffApi.setCustomerStatus(customer.id, moderating, reason).then(() => { setError(undefined); loadAccess(); onChanged(); notifyDone(moderating === 'blocked' ? 'Đã khoá tài khoản' : 'Đã mở khoá'); })}
        />
      ) : null}
      {logs && customer ? <ConnectLogsDialog customerId={customer.id} customerName={title} onClose={() => setLogs(false)} /> : null}

      {picker === 'owner' ? (
        <PersonPicker
          meId=""
          title={conversation.assignedUserId ? 'Chuyển phụ trách' : 'Giao phụ trách'}
          exclude={conversation.assignedUserId ? [conversation.assignedUserId] : []}
          onConfirm={(ids) => staffApi.assign(conversation.id, ids[0]).then(() => { setError(undefined); loadAccess(); onChanged(); notifyDone('Đã chuyển người phụ trách'); })}
          onClose={() => setPicker(undefined)}
        />
      ) : null}
      {picker === 'colleague' ? (
        <PersonPicker
          meId={meId}
          title="Giao trao đổi"
          multi
          confirmLabel="Giao"
          noteLabel="Lời nhắn cho đồng nghiệp"
          exclude={[...(access?.colleagues.map((c) => c.userId) ?? []), ...(conversation.assignedUserId ? [conversation.assignedUserId] : [])]}
          onConfirm={(ids, note) => staffApi.inviteColleagues(conversation.id, ids, note).then(() => { setError(undefined); loadAccess(); onChanged(); notifyDone(ids.length > 1 ? `Đã giao trao đổi cho ${ids.length} đồng nghiệp` : 'Đã giao trao đổi'); })}
          onClose={() => setPicker(undefined)}
        />
      ) : null}
      {grouping && customer ? (
        <GroupDialog
          meId={meId}
          customers={[{ id: customer.id, displayName: customer.displayName || title }]}
          defaultTitle={`Nhóm ${customer.displayName || title}`.slice(0, 120)}
          onClose={() => setGrouping(false)}
          onCreated={(id) => { onChanged(); onOpen(id); notifyDone('Đã tạo nhóm'); }}
        />
      ) : null}
      {resend && customer ? <ResendDialog customer={customer} caps={caps} meName={meName} onClose={() => setResend(false)} /> : null}
      {reentry && customer ? <ReentryDialog customer={customer} caps={caps} meName={meName} onClose={() => setReentry(false)} /> : null}
      {renaming ? (
        <AliasDialog
          realName={realName ?? conversation.title ?? 'Khách'}
          initial={conversation.alias ?? ''}
          onSave={async (alias) => {
            await staffApi.updateConversation(conversation.id, { alias });
            onChanged();
          }}
          onClose={() => setRenaming(false)}
        />
      ) : null}
      {confirm === 'clear' ? (
        <DeleteConversationDialog
          title="Xoá lịch sử trò chuyện?"
          name={title}
          description="Chỉ xoá ở phía bạn, không khôi phục được."
          confirmLabel="Xoá lịch sử"
          errorFallback="Không xoá được lịch sử trò chuyện."
          onConfirm={async () => {
            await staffApi.clearHistory(conversation.id);
            onCleared?.();
            onChanged();
            notifyDone('Đã xoá lịch sử trò chuyện');
          }}
          onClose={() => setConfirm(undefined)}
        />
      ) : null}
      {confirm === 'leave' ? (
        <DeleteConversationDialog
          title="Rời nhóm?"
          name={title}
          description={
            conversation.myRole === 'owner'
              ? 'Hãy nhường quyền trưởng nhóm cho thành viên khác trước khi rời nhóm.'
              : 'Bạn sẽ không còn nhận tin của nhóm này.'
          }
          confirmLabel="Rời nhóm"
          busyLabel="Đang rời…"
          errorFallback="Không rời nhóm được."
          onConfirm={async () => {
            await staffApi.leave(conversation.id);
            notifyDone('Đã rời nhóm');
            if (onLeft) onLeft();
            else onChanged();
          }}
          onClose={() => setConfirm(undefined)}
        />
      ) : null}
      {confirm === 'dissolve' ? (
        <DeleteConversationDialog
          title="Giải tán nhóm?"
          name={title}
          description="Không ai gửi tin vào nhóm được nữa. Không hoàn tác được."
          confirmLabel="Giải tán nhóm"
          busyLabel="Đang giải tán…"
          errorFallback="Không giải tán được nhóm."
          onConfirm={async () => {
            await staffApi.dissolve(conversation.id);
            onChanged();
            notifyDone('Đã giải tán nhóm');
          }}
          onClose={() => setConfirm(undefined)}
        />
      ) : null}
    </ChatInfoPanel>
  );
}
