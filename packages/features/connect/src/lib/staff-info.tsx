'use client';

import type { ConnectLabel, ConnectStaffCapabilities, CustomerShare, InternalNote, ShareLevel, StaffConversation } from '@enterprise-platform/contracts-connect';
import {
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
} from '@enterprise-platform/feature-chat';
import { SearchableSelect, toast } from '@enterprise-platform/shared-ui';
import { ArrowRightLeft, Ban, Copy, Eye, KeyRound, Link2, MessageSquarePlus, Plus, UserPlus, UsersRound, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { staffApi, type ConnectBackend } from './connect-api';
import styles from './connect.module.css';
import { GroupPanel } from './group-panel';
import { SharedSections } from './shared-sections';
import { GroupDialog, PersonPicker, ReentryDialog, ResendDialog, SHARE_LABELS } from './staff-contact';
import { Avatar, copyText, Hint, maskPhone } from './ui-parts';
import ui from './ui.module.css';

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
export function StaffInfo({ conversation, caps, meId, meName, labels, backend, onChanged, onOpen, onClose, className }: {
  readonly conversation: StaffConversation;
  readonly caps: ConnectStaffCapabilities;
  readonly meId: string;
  readonly meName?: string;
  readonly labels: readonly ConnectLabel[];
  readonly backend: ConnectBackend;
  readonly onChanged: () => void;
  readonly onOpen: (conversationId: string) => void;
  readonly onClose?: () => void;
  /** Lớp thêm cho cột (vd. ngăn trượt đè lên khung chat khách trong danh sách Tin nhắn). */
  readonly className?: string;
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
  const [error, setError] = useState<string>();
  const direct = conversation.kind === 'direct' && customer !== null;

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
  const title = conversation.title ?? 'Khách';
  const links = customerLinkActions(conversation, caps, canShare);
  const canResend = links.resend;
  const canReentry = links.reentry;
  // "Giao trao đổi" (thêm đồng nghiệp cùng xem/trả lời): người phụ trách/quản lý hộp thư/xem tất cả, hoặc người đã là thành viên hội thoại (như API).
  const canInviteColleague = direct && (canShare || Boolean(access?.colleagues.some((c) => c.userId.toLowerCase() === meId.toLowerCase())));
  // "Chuyển phụ trách": như API (người được chia sẻ; khách chưa ai nhận thì người giữ Hộp thư chung giao được).
  const canAssign = direct && (canShare || (!conversation.assignedUserId && caps.canManageSharedInbox));
  const canGroup = direct && Boolean(customer && customer.status === 'active' && caps.canManageGroups);
  const quick = canInviteColleague || canAssign || canGroup || canResend || canReentry;

  return (
    <ChatInfoPanel title="Thông tin khách" className={className ? `${ui.info} ${className}` : ui.info} onClose={onClose}>
      <ChatInfoHero avatar={<Avatar seed={customer?.id ?? conversation.id} name={title} size={64} />} title={title} subtitle={direct ? reachText(conversation) : `Nhóm khách · ${conversation.memberCount} thành viên`}>
        {quick ? (
          <ChatInfoQuickRow label="Thao tác với khách">
            {canInviteColleague ? (
              <ChatInfoQuick icon={<UserPlus />} title="Thêm đồng nghiệp cùng xem và trả lời khách này. Khách không biết ai phụ trách; chỉ thấy tên người đã nhắn." onClick={() => setPicker('colleague')}>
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
              <ChatInfoQuick icon={<KeyRound />} title="Khách mất phiên, đổi máy hoặc mất link cũ: link/QR dùng 1 lần trong 7 ngày, vào lại đúng tài khoản và lịch sử cũ. Cấp link mới thì link cũ chưa dùng hết hiệu lực." onClick={() => setReentry(true)}>
                Cấp lại link vào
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
            <ChatInfoField label="Phụ trách">
              <span>{conversation.assignedName ?? 'Chưa ai nhận'}</span>
              {canAssign ? <button type="button" className={ui.link} onClick={() => setPicker('owner')}>Đổi</button> : null}
            </ChatInfoField>
            <ChatInfoField label={<>Cùng xem <Hint text="Đồng nghiệp cùng xem và trả lời khách này. Khách chỉ thấy người đã nhắn." /></>}>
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

      {caps.canManage ? (
        <ChatInfoSection title="Ghi chú nội bộ">
          <span className={ui.muted} style={{ fontSize: 12 }}>Chỉ nhân viên thấy, khách không bao giờ thấy.</span>
          {notes.map((n) => <div key={n.id} className={ui.noteItem}><span>{n.body}</span><span className={ui.noteMeta}>{n.authorName} · {new Date(n.createdAt).toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</span></div>)}
          <textarea className={ui.input} rows={2} style={{ minHeight: 48 }} aria-label="Ghi chú nội bộ" placeholder="Thêm ghi chú" value={noteDraft} onChange={(e) => setNoteDraft(e.target.value)} />
          {noteDraft.trim() ? <button type="button" className={`${ui.btn} ${ui.sm}`} style={{ justifySelf: 'start', alignSelf: 'flex-start' }} onClick={() => void staffApi.addNote(conversation.id, noteDraft.trim()).then((n) => { setNotes([n, ...notes]); setNoteDraft(''); }).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không lưu được.'))}>Lưu</button> : null}
        </ChatInfoSection>
      ) : null}

      {conversation.kind === 'group' ? (
        <>
          <ChatInfoSection title="Nhóm">
            <div className={styles.vars} style={{ display: 'grid', gap: 10 }}>
              <GroupPanel kind="staff" conversationId={conversation.id} meId={meId} people={conversation.people} backend={backend} onChanged={onChanged} />
            </div>
          </ChatInfoSection>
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

      {direct && customer && caps.canManage ? (
        <ChatInfoDangerZone>
          <ChatInfoDangerButton icon={<Ban size={16} aria-hidden="true" />} onClick={() => void act(staffApi.setCustomerStatus(customer.id, customer.status === 'blocked' ? 'active' : 'blocked'))}>
            {customer.status === 'blocked' ? 'Bỏ chặn khách' : 'Chặn khách'}
          </ChatInfoDangerButton>
        </ChatInfoDangerZone>
      ) : null}

      {picker === 'owner' ? (
        <PersonPicker
          meId=""
          title={conversation.assignedUserId ? 'Chuyển phụ trách' : 'Giao phụ trách'}
          description="Người phụ trách nhận tin và thông báo của khách này. Khách không biết ai phụ trách."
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
    </ChatInfoPanel>
  );
}
