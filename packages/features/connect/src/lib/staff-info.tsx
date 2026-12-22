'use client';

import type { ConnectLabel, ConnectStaffCapabilities, CustomerShare, InternalNote, ShareLevel, StaffConversation } from '@enterprise-platform/contracts-connect';
import { SearchableSelect } from '@enterprise-platform/shared-ui';
import { Ban, Copy, Eye, KeyRound, Link2, MessageSquarePlus, Plus, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { staffApi, type ConnectBackend } from './connect-api';
import styles from './connect.module.css';
import { GroupPanel } from './group-panel';
import { SharedPanel } from './shared-panel';
import { PersonPicker, ReentryDialog, ResendDialog, SHARE_LABELS } from './staff-contact';
import { Avatar, copyText, Hint, maskPhone } from './ui-parts';
import ui from './ui.module.css';

type Access = Awaited<ReturnType<typeof staffApi.access>>;

/** Kênh khách đang dùng: app, trình duyệt, chưa vào (khách tạo sẵn chưa mở link). */
function reachPill(conversation: StaffConversation) {
  const c = conversation.customer;
  if (!c) return null;
  if (c.pending) return <span className={`${ui.pill} ${ui.pWaiting}`}>Chưa mở link</span>;
  if (c.reach.app) return <span className={`${ui.pill} ${ui.pDone}`}>Đã kết nối app</span>;
  if (c.reach.browser) return <span className={`${ui.pill} ${ui.pActive}`}>Trình duyệt</span>;
  return <span className={`${ui.pill} ${ui.pPlain}`} title="Khách có thể không thấy tin ngay khi không mở trang">Chưa bật thông báo</span>;
}

/**
 * Cột thông tin khách (chỉ nhân viên): SĐT che, phụ trách + đổi, cùng xem, chia sẻ, nhãn, ghi chú nội bộ, gửi lại link, tệp đã gửi. Nhóm: thành viên, thiết lập, ghi chú, bình chọn.
 * Nút nào không được phép thì ẩn; quyền thật kiểm ở API.
 */
export function StaffInfo({ conversation, caps, meId, meName, labels, backend, onChanged, onOpen, onClose }: {
  readonly conversation: StaffConversation;
  readonly caps: ConnectStaffCapabilities;
  readonly meId: string;
  readonly meName?: string;
  readonly labels: readonly ConnectLabel[];
  readonly backend: ConnectBackend;
  readonly onChanged: () => void;
  readonly onOpen: (conversationId: string) => void;
  readonly onClose?: () => void;
}) {
  const customer = conversation.customer;
  const [access, setAccess] = useState<Access>();
  const [notes, setNotes] = useState<InternalNote[]>([]);
  const [noteDraft, setNoteDraft] = useState('');
  const [showPhone, setShowPhone] = useState(false);
  const [picker, setPicker] = useState<'owner' | 'colleague'>();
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

  return (
    <aside className={ui.info} aria-label="Thông tin khách">
      <div className={ui.prof} style={{ position: 'relative' }}>
        {onClose ? <button type="button" className={`${ui.icon} ${ui.iconMuted} ${ui.infoClose}`} style={{ position: 'absolute', right: -6, top: -6 }} aria-label="Đóng thông tin" onClick={onClose}><X size={18} /></button> : null}
        <Avatar seed={customer?.id ?? conversation.id} name={conversation.title ?? 'Khách'} size={56} />
        <b>{conversation.title ?? 'Khách'}</b>
        {direct ? reachPill(conversation) : <span className={`${ui.pill} ${ui.pPlain}`}>{conversation.memberCount} thành viên</span>}
      </div>

      {direct && customer ? (
        <dl className={ui.kv}>
          <dt>Điện thoại</dt>
          <dd>
            {customer.phone ? (
              <>
                <span>{showPhone ? customer.phone : maskPhone(customer.phone)}</span>
                {!showPhone ? <button type="button" className={`${ui.icon} ${ui.iconMuted}`} style={{ width: 26, height: 26 }} aria-label="Hiện số" title="Hiện số" onClick={() => setShowPhone(true)}><Eye size={14} /></button> : <button type="button" className={`${ui.icon} ${ui.iconMuted}`} style={{ width: 26, height: 26 }} aria-label="Sao chép số" title="Sao chép số" onClick={() => void copyText(customer.phone)}><Copy size={14} /></button>}
                {!customer.phoneVerified ? <Hint text="Số do nhân viên nhập hoặc khách khai, chưa xác minh." /> : null}
              </>
            ) : <span className={ui.muted}>Chưa có</span>}
          </dd>
          <dt>Phụ trách</dt>
          <dd>
            <span>{conversation.assignedName ?? 'Chưa ai nhận'}</span>
            {canShare || (!conversation.assignedUserId && caps.canManageSharedInbox) ? <button type="button" className={ui.link} onClick={() => setPicker('owner')}>Đổi</button> : null}
          </dd>
          <dt>Cùng xem <Hint text="Đồng nghiệp cùng xem và trả lời khách này. Khách chỉ thấy người đã nhắn." /></dt>
          <dd>
            {access && (access.colleagues.length > 0 || access.shares.length > 0) ? (
              <>
                {access.colleagues.filter((c) => c.userId !== conversation.assignedUserId).map((c) => (
                  <span key={c.userId} className={ui.tag}>{c.name}{canShare || c.userId === meId ? <button type="button" className={`${ui.tool}`} style={{ width: 16, height: 16 }} aria-label={`Bớt ${c.name}`} onClick={() => void act(staffApi.removeColleague(conversation.id, c.userId))}><X size={11} /></button> : null}</span>
                ))}
                {access.shares.map((s: CustomerShare) => (
                  <span key={s.id} className={ui.tag} title={s.note ?? undefined}>{s.granteeType === 'unit' ? 'Đơn vị ' : ''}{s.granteeName}{canShare ? <button type="button" className={ui.tool} style={{ width: 16, height: 16 }} aria-label={`Thu hồi ${s.granteeName}`} onClick={() => void act(staffApi.unshare(customer.id, s.id))}><X size={11} /></button> : null}</span>
                ))}
              </>
            ) : <span className={ui.muted}>Chỉ người phụ trách</span>}
            {canShare ? <button type="button" className={ui.link} aria-label="Thêm người cùng xem" onClick={() => setPicker('colleague')}><Plus size={13} /></button> : null}
          </dd>
          <dt>Chia sẻ</dt>
          <dd style={{ display: 'block' }}>
            {canShare && access ? (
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
            ) : <span>{SHARE_LABELS[customer.shareLevel].label}</span>}
          </dd>
          {labels.length > 0 ? (
            <>
              <dt>Nhãn</dt>
              <dd>
                {(caps.canManage ? labels : conversation.labels).map((l) => {
                  const on = conversation.labels.some((x) => x.id === l.id);
                  return caps.canManage
                    ? <button key={l.id} type="button" className={`${ui.tag} ${on ? ui.tagOn : ''}`} style={on ? { color: l.color } : undefined} aria-pressed={on} onClick={() => void act(staffApi.setLabels(conversation.id, on ? conversation.labels.filter((x) => x.id !== l.id).map((x) => x.id) : [...conversation.labels.map((x) => x.id), l.id]))}>{l.name}</button>
                    : <span key={l.id} className={ui.tag}>{l.name}</span>;
                })}
              </dd>
            </>
          ) : null}
        </dl>
      ) : null}

      {caps.canManage ? (
        <div className={ui.note}>
          <b style={{ display: 'flex', gap: 4, alignItems: 'center' }}>Ghi chú nội bộ <Hint text="Chỉ nhân viên thấy, khách không bao giờ thấy." /></b>
          {notes.map((n) => <div key={n.id} className={ui.noteItem}><span>{n.body}</span><span className={ui.noteMeta}>{n.authorName} · {new Date(n.createdAt).toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</span></div>)}
          <textarea className={ui.input} rows={2} style={{ minHeight: 48, background: 'var(--paper)' }} aria-label="Ghi chú nội bộ" placeholder="Thêm ghi chú" value={noteDraft} onChange={(e) => setNoteDraft(e.target.value)} />
          {noteDraft.trim() ? <button type="button" className={`${ui.btn} ${ui.sm}`} style={{ justifySelf: 'start' }} onClick={() => void staffApi.addNote(conversation.id, noteDraft.trim()).then((n) => { setNotes([n, ...notes]); setNoteDraft(''); }).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không lưu được.'))}>Lưu</button> : null}
        </div>
      ) : null}

      {direct && customer && caps.canInvite && customer.verification === 'guest' && customer.status === 'active' && customer.pending && canShare ? (
        <button type="button" className={`${ui.btn} ${ui.sm}`} onClick={() => setResend(true)}><Link2 size={14} /> Gửi lại link</button>
      ) : null}
      {direct && customer && customer.status === 'active' && !customer.pending ? (
        <span style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}>
          <button type="button" className={`${ui.btn} ${ui.sm}`} onClick={() => setReentry(true)}><KeyRound size={14} /> Cấp lại link vào</button>
          <Hint text="Khách mất phiên, đổi máy hoặc mất link cũ: link/QR dùng 1 lần trong 7 ngày, vào lại đúng tài khoản và lịch sử cũ. Cấp link mới thì link cũ chưa dùng hết hiệu lực." />
        </span>
      ) : null}

      {conversation.kind === 'group' ? (
        <div className={styles.vars} style={{ display: 'grid', gap: 10 }}>
          <GroupPanel kind="staff" conversationId={conversation.id} meId={meId} people={conversation.people} backend={backend} onChanged={onChanged} />
          <div className={ui.box}>
            <b className={ui.small}>Khách trong nhóm</b>
            {conversation.people.filter((p) => p.type === 'customer').map((p) => (
              <div key={p.id} className={ui.bar}>
                <span>{p.displayName}</span>
                <button type="button" className={`${ui.btn} ${ui.sm}`} onClick={() => void staffApi.openDirect(p.id).then((c) => { onOpen(c.id); onChanged(); }).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không nhắn riêng được.'))}><MessageSquarePlus size={13} /> Nhắn riêng</button>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      <div className={ui.box}>
        <b className={ui.small}>Tệp đã gửi</b>
        <div className={styles.vars}><SharedPanel backend={backend} conversationId={conversation.id} /></div>
      </div>

      {direct && customer && caps.canManage ? (
        <button type="button" className={`${ui.link} ${ui.danger}`} style={{ justifySelf: 'start', display: 'inline-flex', gap: 6, alignItems: 'center' }} onClick={() => void act(staffApi.setCustomerStatus(customer.id, customer.status === 'blocked' ? 'active' : 'blocked'))}>
          <Ban size={14} /> {customer.status === 'blocked' ? 'Bỏ chặn khách' : 'Chặn khách'}
        </button>
      ) : null}
      {error ? <p className={ui.err} role="alert">{error}</p> : null}

      {picker === 'owner' ? <PersonPicker meId="" title="Đổi người phụ trách" exclude={conversation.assignedUserId ? [conversation.assignedUserId] : []} onConfirm={(ids) => staffApi.assign(conversation.id, ids[0]).then(() => { loadAccess(); onChanged(); })} onClose={() => setPicker(undefined)} /> : null}
      {picker === 'colleague' ? <PersonPicker meId={meId} title="Thêm người cùng xem" multi confirmLabel="Thêm" exclude={access?.colleagues.map((c) => c.userId)} onConfirm={(ids) => staffApi.inviteColleagues(conversation.id, ids).then(() => { loadAccess(); onChanged(); })} onClose={() => setPicker(undefined)} /> : null}
      {resend && customer ? <ResendDialog customer={customer} caps={caps} meName={meName} onClose={() => setResend(false)} /> : null}
      {reentry && customer ? <ReentryDialog customer={customer} caps={caps} meName={meName} onClose={() => setReentry(false)} /> : null}
    </aside>
  );
}
