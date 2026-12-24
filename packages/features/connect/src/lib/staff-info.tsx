'use client';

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
  DeleteConversationDialog,
} from '@enterprise-platform/feature-chat';
import { SearchableSelect, toast } from '@enterprise-platform/shared-ui';
import { ArrowRightLeft, Ban, Copy, Eye, KeyRound, Link2, LogOut, MessageSquarePlus, Pencil, Phone, Plus, Trash2, UserPlus, UsersRound, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { staffApi, type ConnectBackend } from './connect-api';
import styles from './connect.module.css';
import { connectDisplayName, connectRealName } from './display-name';
import { GroupPanel } from './group-panel';
import { ErpProfileSection } from './erp-profile';
import { ConnectCallHistory } from './call/connect-call-history';
import { GroupW3Sections, StaffInviteTrace } from './group-w3-sections';
import { StaffGroupLinks } from './staff-group-manage';
import { SharedSections } from './shared-sections';
import { GroupDialog, PersonPicker, ReentryDialog, ResendDialog, SHARE_LABELS } from './staff-contact';
import { Avatar, copyText, Hint, maskPhone } from './ui-parts';
import ui from './ui.module.css';
import { WorkTicketSection } from './work/work-ticket';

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

/** Khách đã có TÀI KHOẢN đăng nhập dùng chung (SĐT + mật khẩu) chưa; máy chủ cũ không gửi trường này thì không biết (undefined, ẩn dòng). */
function customerHasPassword(customer: StaffCustomer): boolean | undefined {
  const value = (customer as StaffCustomer & { readonly hasPassword?: boolean }).hasPassword;
  return typeof value === 'boolean' ? value : undefined;
}

/** Câu trên nút "Giao trao đổi" (tooltip). */
export const SHARE_CHAT_HINT = 'Thêm đồng nghiệp cùng xem và trả lời khách này. Khách thấy tên người phụ trách; đồng nghiệp được giao chỉ hiện tên khi đã nhắn.';
/** Câu trên nút "Cấp lại link vào" (tooltip). */
export const REENTRY_HINT =
  'Khách mất phiên, đổi máy, mất link cũ hoặc quên mật khẩu: link/QR dùng 1 lần trong 7 ngày, vào lại đúng tài khoản và lịch sử cũ; trong 30 phút sau khi vào đặt được mật khẩu mới (khi tài khoản chỉ làm việc với công ty mình). Cấp link mới thì link cũ chưa dùng hết hiệu lực.';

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
 * phần đầu (ảnh, tên, kênh, nút Gửi lại link / Cấp lại link vào), mục "Thông tin khách" (SĐT che, phụ trách, cùng xem, chia sẻ, nhãn), "Ghi chú nội bộ",
 * nhóm (thành viên, thiết lập, ghi chú, bình chọn, khách trong nhóm), Ảnh/Video, Tệp, Liên kết và nút Chặn khách ở cuối.
 * Nút nào không được phép thì ẩn; quyền thật kiểm ở API.
 */
export function StaffInfo({ conversation, caps, meId, meName, labels, backend, onChanged, onOpen, onClose, onLeft, onCleared, className, onOpenCrmBoard }: {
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
  const [error, setError] = useState<string>();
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

  return (
    <ChatInfoPanel title={group ? 'Thông tin nhóm' : 'Thông tin khách'} className={className ? `${ui.info} ${className}` : ui.info} onClose={onClose}>
      <ChatInfoHero
        avatar={<Avatar seed={customer?.id ?? conversation.id} name={realName ?? title} size={64} />}
        title={<span title={realName ? `${title} (${realName})` : title}>{title}</span>}
        subtitle={direct ? (realName ? `${realName} · ${reachText(conversation)}` : reachText(conversation)) : dissolved ? 'Nhóm khách · Đã giải tán' : `Nhóm khách · ${conversation.memberCount} thành viên`}
      >
        {direct ? (
          <ChatInfoChips>
            <ChatInfoChip icon={<Pencil size={14} aria-hidden="true" />} title="Đặt tên riêng cho khách này, chỉ mình bạn thấy" onClick={() => setRenaming(true)}>
              Đổi tên gợi nhớ
            </ChatInfoChip>
          </ChatInfoChips>
        ) : null}
        {quick ? (
          <ChatInfoQuickRow label="Thao tác với khách">
            {canInviteColleague ? (
              <ChatInfoQuick icon={<UserPlus />} title={SHARE_CHAT_HINT} onClick={() => setPicker('colleague')}>
                Giao trao đổi
              </ChatInfoQuick>
            ) : null}
            {canAssign ? (
              <ChatInfoQuick icon={<ArrowRightLeft />} title={conversation.assignedUserId ? 'Chuyển khách cho người khác phụ trách' : 'Giao khách cho một người phụ trách'} onClick={() => setPicker('owner')}>
                {conversation.assignedUserId ? 'Chuyển phụ trách' : 'Giao phụ trách'}
              </ChatInfoQuick>
            ) : null}
            {canGroup ? (
              <ChatInfoQuick icon={<UsersRound />} title="Tạo nhóm chat mới gồm khách này và đồng nghiệp bạn chọn" onClick={() => setGrouping(true)}>
                Tạo nhóm
              </ChatInfoQuick>
            ) : null}
            {canResend ? (
              <ChatInfoQuick icon={<Link2 />} title="Khách chưa mở link: cấp link mới (link cũ hết hiệu lực) rồi gửi qua Zalo hoặc QR" onClick={() => setResend(true)}>
                Gửi lại link
              </ChatInfoQuick>
            ) : null}
            {canReentry ? (
              <ChatInfoQuick icon={<KeyRound />} title={REENTRY_HINT} onClick={() => setReentry(true)}>
                Cấp lại link vào
              </ChatInfoQuick>
            ) : null}
          </ChatInfoQuickRow>
        ) : null}
      </ChatInfoHero>

      {error ? <p className={ui.err} role="alert" style={{ margin: '8px 14px 0' }}>{error}</p> : null}

      {/* Hồ sơ ERP (mẫu màn 7): khách hàng CRM đã gắn, phụ trách, công nợ, đơn mở, ticket; gắn khách / quyền cổng của khách. Ẩn khi công ty chưa bật CRM. */}
      {/* Cùng khối: bản ghi tạo từ chat + "Tạo ticket từ chat" (W5) và lịch sử gọi của khách (W6, mẫu màn 13 "lưu vào hồ sơ khách hàng ERP"). */}
      {direct && customer ? (
        <ErpProfileSection
          customerId={customer.id}
          conversationId={conversation.id}
          onOpenBoard={onOpenCrmBoard}
          onChanged={onChanged}
          extra={
            <>
              <WorkTicketSection bare conversationId={conversation.id} onOpenConversation={onOpen} />
              <CallHistoryBlock customerId={customer.id} />
            </>
          }
        />
      ) : null}

      {direct && customer ? (
        <ChatInfoSection title="Thông tin khách">
          <ChatInfoFields>
            <ChatInfoField label="Điện thoại">
              {customer.phone ? (
                <>
                  <span>{showPhone ? customer.phone : maskPhone(customer.phone)}</span>
                  {!showPhone ? (
                    <button type="button" className={`${ui.icon} ${ui.iconMuted}`} style={smallIcon} aria-label="Hiện số" title="Hiện số" onClick={() => setShowPhone(true)}><Eye size={14} /></button>
                  ) : (
                    <button type="button" className={`${ui.icon} ${ui.iconMuted}`} style={smallIcon} aria-label="Sao chép số" title="Sao chép số" onClick={() => void copyText(customer.phone)}><Copy size={14} /></button>
                  )}
                  {!customer.phoneVerified ? <Hint text="Số do nhân viên nhập hoặc khách khai, chưa xác minh." /> : null}
                </>
              ) : <span className={ui.muted}>Chưa có</span>}
            </ChatInfoField>
            {hasPassword !== undefined ? (
              <ChatInfoField label={<>Đăng nhập <Hint text="Khách có tài khoản (số điện thoại + mật khẩu) dùng chung mọi doanh nghiệp. Quên mật khẩu: bấm Cấp lại link vào, khách mở link trong 30 phút rồi đặt mật khẩu mới (chỉ khi tài khoản chỉ làm việc với công ty mình)." /></>}>
                <span>{hasPassword ? 'Có tài khoản đăng nhập' : 'Chưa có tài khoản đăng nhập'}</span>
              </ChatInfoField>
            ) : null}
            <ChatInfoField label="Phụ trách">
              <span>{conversation.assignedName ?? 'Chưa ai nhận'}</span>
              {canAssign ? <button type="button" className={ui.link} onClick={() => setPicker('owner')}>Đổi</button> : null}
            </ChatInfoField>
            <ChatInfoField label={<>Cùng xem <Hint text="Đồng nghiệp cùng xem và trả lời khách này. Khách chỉ thấy tên đồng nghiệp khi người đó đã nhắn." /></>}>
              {access && (access.colleagues.length > 0 || access.shares.length > 0) ? (
                <>
                  {access.colleagues.filter((c) => c.userId !== conversation.assignedUserId).map((c) => (
                    <span key={c.userId} className={ui.tag}>{c.name}{canShare || c.userId === meId ? <button type="button" className={ui.tool} style={{ width: 16, height: 16 }} aria-label={`Bớt ${c.name}`} onClick={() => void act(staffApi.removeColleague(conversation.id, c.userId))}><X size={11} /></button> : null}</span>
                  ))}
                  {access.shares.map((s: CustomerShare) => (
                    <span key={s.id} className={ui.tag} title={s.note ?? undefined}>{s.granteeType === 'unit' ? 'Đơn vị ' : ''}{s.granteeName}{canShare ? <button type="button" className={ui.tool} style={{ width: 16, height: 16 }} aria-label={`Thu hồi ${s.granteeName}`} onClick={() => void act(staffApi.unshare(customer.id, s.id))}><X size={11} /></button> : null}</span>
                  ))}
                </>
              ) : <span className={ui.muted}>Chỉ người phụ trách</span>}
              {canInviteColleague ? <button type="button" className={ui.link} aria-label="Thêm người cùng xem" onClick={() => setPicker('colleague')}><Plus size={13} /></button> : null}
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
                    ? <button key={l.id} type="button" className={`${ui.tag} ${on ? ui.tagOn : ''}`} style={on ? { color: l.color } : undefined} aria-pressed={on} onClick={() => void act(staffApi.setLabels(conversation.id, on ? conversation.labels.filter((x) => x.id !== l.id).map((x) => x.id) : [...conversation.labels.map((x) => x.id), l.id]))}>{l.name}</button>
                    : <span key={l.id} className={ui.tag}>{l.name}</span>;
                })}
              </ChatInfoField>
            ) : null}
          </ChatInfoFields>
        </ChatInfoSection>
      ) : null}

      {/* Hội thoại nhóm (không có khối "Hồ sơ ERP" của một khách): bản ghi tạo từ chat (W5) và lịch sử gọi của nhóm (W6) ở mục riêng. */}
      {!(direct && customer) ? <WorkTicketSection conversationId={conversation.id} onOpenConversation={onOpen} /> : null}
      {!(direct && customer) ? (
        <ChatInfoSection title="Lịch sử gọi" defaultOpen={false}>
          <ConnectCallHistory {...(!group && conversation.customer ? { customerId: conversation.customer.id } : { conversationId: conversation.id })} compact />
        </ChatInfoSection>
      ) : null}
      {direct && customer ? (
        /* Phần W3: ai mời khách này, khách đã mời ai, đồng nghiệp của khách chờ duyệt (tự ẩn khi không có gì). */
        <StaffInviteTrace customerId={customer.id} onChanged={onChanged} />
      ) : null}

      {caps.canManage ? (
        <ChatInfoSection title="Ghi chú nội bộ">
          <span className={ui.muted} style={{ fontSize: 12 }}>Chỉ nhân viên thấy, khách không bao giờ thấy.</span>
          {notes.map((n) => <div key={n.id} className={ui.noteItem}><span>{n.body}</span><span className={ui.noteMeta}>{n.authorName} · {new Date(n.createdAt).toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</span></div>)}
          <textarea className={ui.input} rows={2} style={{ minHeight: 48 }} aria-label="Ghi chú nội bộ" placeholder="Thêm ghi chú" value={noteDraft} onChange={(e) => setNoteDraft(e.target.value)} />
          {noteDraft.trim() ? <button type="button" className={`${ui.btn} ${ui.sm}`} style={{ justifySelf: 'start', alignSelf: 'flex-start' }} onClick={() => void staffApi.addNote(conversation.id, noteDraft.trim()).then((n) => { setNotes([n, ...notes]); setNoteDraft(''); }).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không lưu được.'))}>Lưu</button> : null}
        </ChatInfoSection>
      ) : null}

      {group ? (
        <>
          <ChatInfoSection title="Nhóm">
            <div className={styles.vars} style={{ display: 'grid', gap: 10 }}>
              <GroupPanel kind="staff" conversationId={conversation.id} meId={meId} people={conversation.people} backend={backend} onChanged={onChanged} manageMembers={caps.canManageGroups && !dissolved} />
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
          <ChatInfoSection title="Khách trong nhóm">
            <ChatInfoList>
              {conversation.people.filter((p) => p.type === 'customer').map((p) => (
                <ChatInfoRow
                  key={p.id}
                  icon={<Avatar seed={p.id} name={p.displayName} size={36} />}
                  title={p.displayName}
                  meta="Bấm để nhắn riêng"
                  trailing={<MessageSquarePlus size={16} aria-hidden="true" />}
                  onClick={() => void staffApi.openDirect(p.id).then((c) => { onOpen(c.id); onChanged(); }).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không nhắn riêng được.'))}
                />
              ))}
            </ChatInfoList>
          </ChatInfoSection>
        </>
      ) : null}

      <SharedSections backend={backend} conversationId={conversation.id} />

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
        {direct && customer && caps.canManage ? (
          <ChatInfoDangerButton icon={<Ban size={16} aria-hidden="true" />} onClick={() => void act(staffApi.setCustomerStatus(customer.id, customer.status === 'blocked' ? 'active' : 'blocked'))}>
            {customer.status === 'blocked' ? 'Bỏ chặn khách' : 'Chặn khách'}
          </ChatInfoDangerButton>
        ) : null}
      </ChatInfoDangerZone>

      {picker === 'owner' ? (
        <PersonPicker
          meId=""
          title={conversation.assignedUserId ? 'Chuyển phụ trách' : 'Giao phụ trách'}
          description="Người phụ trách nhận tin và thông báo của khách này. Khách thấy tên người phụ trách."
          exclude={conversation.assignedUserId ? [conversation.assignedUserId] : []}
          onConfirm={(ids) => staffApi.assign(conversation.id, ids[0]).then(() => { setError(undefined); loadAccess(); onChanged(); notifyDone('Đã chuyển người phụ trách'); })}
          onClose={() => setPicker(undefined)}
        />
      ) : null}
      {picker === 'colleague' ? (
        <PersonPicker
          meId={meId}
          title="Giao trao đổi"
          description="Đồng nghiệp được thêm vào hội thoại, xem lịch sử và trả lời khách. Khách chỉ thấy tên người đã nhắn."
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
          description="Chỉ mình bạn thấy tên này, trong danh sách trò chuyện và đầu khung chat. Tên thật của khách không thay đổi."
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
          description="Chỉ xoá ở phía bạn: toàn bộ tin nhắn cũ sẽ biến mất khỏi máy của bạn, người khác trong cuộc trò chuyện vẫn thấy đầy đủ. Không thể khôi phục."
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
              ? 'Bạn là trưởng nhóm: hãy nhường quyền trưởng nhóm cho thành viên khác (mục Nhóm ở trên) trước khi rời nhóm.'
              : 'Bạn sẽ không còn nhận tin của nhóm này. Người trong nhóm có thể thêm bạn lại.'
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
          description="Không ai gửi tin vào nhóm được nữa; mọi thành viên vẫn xem lại được lịch sử. Hành động này không hoàn tác được."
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

/** "📞 Lịch sử gọi" trong khối "Hồ sơ ERP" (W6, mẫu màn 13): thu gọn mặc định, mở ra mới tải (như mục riêng của W6 trước khi gộp). */
function CallHistoryBlock({ customerId }: { customerId: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div style={{ display: 'grid', gap: 4 }}>
      <button type="button" className={ui.link} style={{ justifySelf: 'start' }} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <Phone size={14} aria-hidden="true" /> Lịch sử gọi {open ? "▾" : "▸"}
      </button>
      {open ? <ConnectCallHistory customerId={customerId} compact /> : null}
    </div>
  );
}
