'use client';

import type { ConnectScopeSettings, ConnectStaffCapabilities, CustomerShare, ShareLevel, StaffConversation, StaffCustomer, StaffInvitation } from '@enterprise-platform/contracts-connect';
import { Bell, Copy, Phone, Globe, HelpCircle, Link2, Lock, MessageSquarePlus, QrCode, Settings, Share2, Smartphone, Trash2, UserPlus, Users, X } from 'lucide-react';
import { SearchableSelect } from '@enterprise-platform/shared-ui';
import QRCode from 'qrcode';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { createBackend, staffApi } from './connect-api';
import { startCustomerCall } from './customer-call';
import styles from './connect.module.css';

/** Nhãn "?" gọn: giải thích nằm trong tooltip, không chiếm chỗ trên màn hình. */
export function Hint({ text }: { text: string }) {
  return <span role="img" aria-label={text} title={text} style={{ display: 'inline-flex', color: 'var(--c-muted)', cursor: 'help' }}><HelpCircle size={14} /></span>;
}

const fold = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase();

const RECENT_KEY = 'connect.recent-people';
function recentIds(): string[] {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as string[];
  } catch {
    return [];
  }
}
function rememberIds(ids: readonly string[]): void {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify([...new Set([...ids, ...recentIds()])].slice(0, 8)));
  } catch {
    /* bỏ qua */
  }
}

export const SHARE_LABELS: Record<ShareLevel, { label: string; icon: ReactNode }> = {
  private: { label: 'Riêng tư', icon: <Lock size={12} /> },
  unit: { label: 'Phòng ban', icon: <Users size={12} /> },
  company: { label: 'Toàn công ty', icon: <Globe size={12} /> },
};

function Overlay({ label, onClose, children }: { label: string; onClose: () => void; children: ReactNode }) {
  return (
    <div role="dialog" aria-modal="true" aria-label={label} className={styles.root} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }} style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.45)', display: 'grid', placeItems: 'center', padding: 16, zIndex: 50 }}>
      <div className={styles.card} style={{ width: 'min(28rem, 100%)', maxHeight: '90dvh', overflow: 'auto' }}>{children}</div>
    </div>
  );
}

/**
 * Chọn đồng nghiệp: gõ là ra (tìm không dấu), gợi ý người hay chọn gần đây. `multi` = false: bấm một người là xong (MỘT chạm, không hộp thoại lồng);
 * `multi`: tích nhiều người rồi bấm nút xác nhận; ghi chú/hạn là tuỳ chọn thu gọn, mặc định không hạn.
 */
export function PersonPicker({ meId, title, multi = false, confirmLabel = 'Xác nhận', withNote = false, exclude, onConfirm, onClose }: {
  readonly meId: string;
  readonly title: string;
  readonly multi?: boolean;
  readonly confirmLabel?: string;
  readonly withNote?: boolean;
  readonly exclude?: readonly string[];
  readonly onConfirm: (ids: string[], extra: { note?: string; expiresInHours?: number }) => Promise<unknown> | void;
  readonly onClose: () => void;
}) {
  const [people, setPeople] = useState<Array<{ id: string; fullName: string; email: string }>>([]);
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [note, setNote] = useState('');
  const [hours, setHours] = useState('');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    staffApi.people().then((r) => setPeople(r.people)).catch(() => setError('Không tải được danh sách nhân viên.'));
  }, []);
  const skip = useMemo(() => new Set([meId.toLowerCase(), ...(exclude ?? []).map((x) => x.toLowerCase())]), [meId, exclude]);
  const recent = useMemo(() => (typeof window === 'undefined' ? [] : recentIds()), []);
  const shown = useMemo(() => {
    const q = fold(query.trim());
    const list = people.filter((p) => !skip.has(p.id.toLowerCase()) && (!q || fold(`${p.fullName} ${p.email}`).includes(q)));
    return q ? list : [...list].sort((a, b) => Number(recent.includes(b.id)) - Number(recent.includes(a.id)) || a.fullName.localeCompare(b.fullName, 'vi'));
  }, [people, query, skip, recent]);
  const run = async (ids: string[]) => {
    setBusy(true);
    try {
      await onConfirm(ids, { ...(note.trim() ? { note: note.trim() } : {}), ...(hours && Number(hours) > 0 ? { expiresInHours: Number(hours) } : {}) });
      rememberIds(ids);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không thực hiện được.');
      setBusy(false);
    }
  };
  return (
    <Overlay label={title} onClose={onClose}>
      <h2 className={styles.title}>{title}</h2>
      <input className={styles.input} autoFocus aria-label="Tìm nhân viên" placeholder="Tên nhân viên" value={query} onChange={(e) => setQuery(e.target.value)} />
      <div style={{ display: 'grid', gap: 2, maxHeight: '40dvh', overflow: 'auto' }}>
        {shown.slice(0, 80).map((p) => {
          const on = picked.includes(p.id);
          return (
            <button key={p.id} type="button" className={styles.row} disabled={busy} style={on ? { borderColor: 'var(--c-brand)' } : undefined} aria-pressed={multi ? on : undefined} onClick={() => (multi ? setPicked(on ? picked.filter((x) => x !== p.id) : [...picked, p.id]) : void run([p.id]))}>
              <span className={styles.rowTitle}>{p.fullName}{recent.includes(p.id) && !query ? ' ·' : ''}</span>
              <span className={styles.rowPreview}>{p.email}</span>
            </button>
          );
        })}
        {shown.length === 0 ? <div className={styles.empty}>Không có kết quả</div> : null}
      </div>
      {multi && withNote ? (
        <details>
          <summary className={styles.muted}>Ghi chú, hạn</summary>
          <div style={{ display: 'grid', gap: 6, marginTop: 6 }}>
            <input className={styles.input} aria-label="Ghi chú" placeholder="Ghi chú" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
            <input className={styles.input} aria-label="Hạn (giờ)" placeholder="Hạn (giờ), trống = không hạn" inputMode="numeric" value={hours} onChange={(e) => setHours(e.target.value.replace(/\D/g, ''))} />
          </div>
        </details>
      ) : null}
      {error ? <p className={styles.err} role="alert">{error}</p> : null}
      <div className={styles.reactions}>
        {multi ? <button type="button" className={`${styles.btn} ${styles.btnPrimary}`} disabled={busy || picked.length === 0} onClick={() => void run(picked)}>{confirmLabel}{picked.length ? ` (${picked.length})` : ''}</button> : null}
        <button type="button" className={styles.btn} onClick={onClose}>Đóng</button>
      </div>
    </Overlay>
  );
}

/** Link + QR + tin soạn sẵn: dùng chung cho "Mời khách", "Tạo khách" và "Gửi lại link". */
export function LinkBox({ link, caps }: { link: string; caps: ConnectStaffCapabilities }) {
  const [qr, setQr] = useState<string>();
  useEffect(() => {
    void QRCode.toDataURL(link, { margin: 1, width: 240 }).then(setQr);
  }, [link]);
  const short = link.replace(/^https?:\/\//, '');
  const stores = [caps.app.androidUrl ? `CH Play: ${caps.app.androidUrl}` : '', caps.app.iosUrl ? `App Store: ${caps.app.iosUrl}` : ''].filter(Boolean).join(' · ');
  const message = `Mời trao đổi với ${caps.tenantName || 'doanh nghiệp'}: ${link}. Dùng trình duyệt hoặc app ${caps.app.name}${stores ? ` (${stores})` : ''}`;
  const canShare = typeof navigator !== 'undefined' && 'share' in navigator;
  return (
    <div style={{ display: 'grid', gap: 8 }}>
      {qr ? <img src={qr} alt="Mã QR" width={240} height={240} style={{ justifySelf: 'center' }} /> : null}
      <span className={styles.muted} style={{ textAlign: 'center', fontSize: 12 }}>Khách quét bằng camera điện thoại hoặc Zalo</span>
      <input className={styles.input} readOnly value={short} aria-label="Link" onFocus={(e) => e.currentTarget.select()} />
      <div className={styles.reactions}>
        <button type="button" className={styles.btn} onClick={() => void navigator.clipboard?.writeText(link)}><Copy size={14} /> Link</button>
        <button type="button" className={styles.btn} onClick={() => void navigator.clipboard?.writeText(message)}><Copy size={14} /> Tin mời</button>
        {canShare ? <button type="button" className={styles.btn} onClick={() => void navigator.share({ title: 'Mời trao đổi', text: message, url: link })}><Share2 size={14} /> Chia sẻ</button> : null}
        {qr ? <a className={styles.btn} href={qr} download="svn-connect-qr.png"><QrCode size={14} /> QR</a> : null}
      </div>
    </div>
  );
}

/** "Mời khách": tạo khách trước (mặc định) hoặc link/QR chung. Tối đa 2-3 chạm: gõ tên → Tạo → sao chép/chia sẻ. */
export function InviteDialog({ caps, onClose, onOpenConversation }: { caps: ConnectStaffCapabilities; onClose: () => void; onOpenConversation: (conversationId: string) => void }) {
  const [mode, setMode] = useState<'customer' | 'shared'>('customer');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [first, setFirst] = useState('');
  const [made, setMade] = useState<{ path: string; conversationId?: string; messageSent?: boolean }>();
  const [list, setList] = useState<StaffInvitation[]>([]);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    staffApi.invitations().then(setList).catch(() => undefined);
  }, [made]);
  const link = made && caps.portalOrigin ? `${caps.portalOrigin}${made.path}` : undefined;
  const create = async () => {
    setBusy(true);
    setError(undefined);
    try {
      if (mode === 'shared') setMade({ path: (await staffApi.createInvitation({ shared: true, label: 'Link chung' })).path });
      else {
        const res = await staffApi.createCustomer({ displayName: name.trim(), ...(phone.trim() ? { phone: phone.trim() } : {}), ...(first.trim() ? { firstMessage: first.trim() } : {}) });
        setMade({ path: res.path, conversationId: res.conversationId, messageSent: res.messageSent });
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không tạo được.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Overlay label="Mời khách" onClose={onClose}>
      <h2 className={styles.title}>Mời khách</h2>
      {!caps.portalOrigin ? <p className={styles.err} role="alert">Chưa cấu hình địa chỉ cổng khách.</p> : null}
      {!made ? (
        <>
          <div className={styles.reactions}>
            <button type="button" className={styles.chip} aria-pressed={mode === 'customer'} onClick={() => setMode('customer')}>Khách cụ thể</button>
            <button type="button" className={styles.chip} aria-pressed={mode === 'shared'} onClick={() => setMode('shared')}>Link/QR chung</button>
            <Hint text={mode === 'customer' ? 'Tạo sẵn khách và hội thoại, có thể viết trước tin nhắn. Khách chỉ thấy sau khi mở link.' : 'Ai quét cũng vào hộp thư chung, chưa có người phụ trách.'} />
          </div>
          {mode === 'customer' ? (
            <>
              <label className={styles.field}><span>Tên khách</span><input autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={80} /></label>
              <label className={styles.field}><span>Số điện thoại</span><input value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" placeholder="Không bắt buộc" /></label>
              <label className={styles.field}><span>Tin nhắn đầu tiên</span><input value={first} onChange={(e) => setFirst(e.target.value)} maxLength={1000} placeholder="Không bắt buộc" /></label>
            </>
          ) : null}
          {error ? <p className={styles.err} role="alert">{error}</p> : null}
          <button type="button" className={`${styles.btn} ${styles.btnPrimary}`} disabled={busy || (mode === 'customer' && !name.trim())} onClick={() => void create()}>{mode === 'customer' ? 'Tạo khách' : 'Tạo link'}</button>
        </>
      ) : null}
      {made && link ? (
        <>
          {made.messageSent === false ? <p className={styles.err} role="alert">Chưa gửi được tin đầu tiên.</p> : null}
          <LinkBox link={link} caps={caps} />
          {made.conversationId ? <button type="button" className={`${styles.btn} ${styles.btnPrimary}`} onClick={() => { onOpenConversation(made.conversationId as string); onClose(); }}><MessageSquarePlus size={14} /> Mở hội thoại</button> : null}
          <button type="button" className={styles.btn} onClick={() => { setMade(undefined); setName(''); setPhone(''); setFirst(''); }}>Tạo thêm</button>
        </>
      ) : null}
      {list.length > 0 && !made ? (
        <details>
          <summary className={styles.muted}>Link đã tạo</summary>
          {list.slice(0, 8).map((i) => (
            <div key={i.id} className={styles.bar} style={{ marginTop: 4 }}>
              <span style={{ flex: 1 }}>{i.shared ? 'Link chung' : (i.inviteeName ?? (i.label || 'Không tên'))} · …{i.codeHint} · {i.state === 'active' ? `đã dùng ${i.usedCount}` : i.state}</span>
              {i.state === 'active' ? <button type="button" className={styles.iconBtn} aria-label="Thu hồi" onClick={() => void staffApi.revokeInvitation(i.id).then(() => staffApi.invitations().then(setList))}><Trash2 size={14} /></button> : null}
            </div>
          ))}
        </details>
      ) : null}
      <button type="button" className={styles.btn} onClick={onClose}>Đóng</button>
    </Overlay>
  );
}

/** Biểu tượng khả năng liên lạc (App / Trình duyệt / Zalo): sáng = tin mới tới được khách khi họ không mở trang. */
function ReachIcons({ customer }: { customer: StaffCustomer }) {
  const { reach } = customer;
  const item = (on: boolean, label: string, icon: ReactNode) => <span key={label} role="img" aria-label={`${label}: ${on ? 'bật' : 'tắt'}`} title={`${label}: ${on ? 'bật' : 'tắt'}`} style={{ opacity: on ? 1 : 0.3, display: 'inline-flex' }}>{icon}</span>;
  return <span className={styles.reactions}>{[item(reach.app, 'Ứng dụng', <Smartphone size={14} />), item(reach.browser, 'Trình duyệt', <Bell size={14} />), item(reach.zalo, 'Zalo', <span style={{ fontSize: 11, fontWeight: 700 }}>Z</span>)]}</span>;
}

/** Danh bạ khách: Nhắn tin (một chạm), thêm vào nhóm, tạo nhóm từ nhiều khách; hiện khả năng liên lạc và cảnh báo khi không có kênh nào. */
export function CustomerDirectory({ caps, meId, groups, onOpen, onChanged }: { caps: ConnectStaffCapabilities; meId: string; groups: readonly StaffConversation[]; onOpen: (conversationId: string) => void; onChanged: () => void }) {
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<StaffCustomer[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [resend, setResend] = useState<string>();
  const [groupDialog, setGroupDialog] = useState(false);
  const [title, setTitle] = useState('');
  const [staffPick, setStaffPick] = useState(false);
  const [staffIds, setStaffIds] = useState<string[]>([]);
  const reload = () => staffApi.customers(q.trim()).then(setRows).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không tải được danh sách khách.'));
  useEffect(() => {
    const timer = setTimeout(() => void reload(), 200);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);
  const fail = (cause: unknown) => setError(cause instanceof Error ? cause.message : 'Thao tác không thành công.');
  const none = (c: StaffCustomer) => c.reach.joined && !c.reach.app && !c.reach.browser && !c.reach.zalo;
  return (
    <div style={{ display: 'grid', gap: 6, padding: 8 }}>
      <input className={styles.input} aria-label="Tìm khách" placeholder="Tên hoặc số điện thoại" value={q} onChange={(e) => setQ(e.target.value)} />
      {selected.length > 0 && caps.canManageGroups ? (
        <div className={styles.reactions}>
          <button type="button" className={`${styles.btn} ${styles.btnPrimary}`} onClick={() => setGroupDialog(true)}><Users size={14} /> Tạo nhóm ({selected.length})</button>
          <button type="button" className={styles.btn} onClick={() => setSelected([])}>Bỏ chọn</button>
        </div>
      ) : null}
      {error ? <p className={styles.err} role="alert">{error}</p> : null}
      {notice ? <p className={styles.muted} role="status">{notice}</p> : null}
      {rows.length === 0 ? <div className={styles.empty}>Không có khách</div> : null}
      {rows.map((c) => (
        <div key={c.id} className={styles.bar} style={{ display: 'grid', gap: 4, padding: 8 }}>
          <div className={styles.rowTop}>
            {caps.canManageGroups ? <input type="checkbox" aria-label={`Chọn ${c.displayName}`} checked={selected.includes(c.id)} onChange={() => setSelected(selected.includes(c.id) ? selected.filter((x) => x !== c.id) : [...selected, c.id])} /> : null}
            <span className={styles.rowTitle}>{c.displayName}</span>
            <ReachIcons customer={c} />
          </div>
          <span className={styles.reactions}>
            {c.pending ? <span className={`${styles.tag} ${styles.tagWarn}`}>Chờ tham gia</span> : c.verification === 'guest' ? <span className={`${styles.tag} ${styles.tagWarn}`}>Chưa xác minh</span> : null}
            {c.link.state === 'unused' ? <span className={styles.tag}>Link: chưa dùng</span> : c.link.state === 'used' ? <span className={styles.tag} title="Link chỉ dùng trên thiết bị đầu tiên">Link: {c.link.device}</span> : null}
            {c.ownerName ? <span className={styles.tag}>Phụ trách: {c.ownerName}</span> : <span className={styles.tag}>Hộp thư chung</span>}
            <span className={styles.tag} title={SHARE_LABELS[c.shareLevel].label}>{SHARE_LABELS[c.shareLevel].icon} {SHARE_LABELS[c.shareLevel].label}</span>
          </span>
          {none(c) && c.verification === 'guest' ? <span className={styles.err} style={{ padding: 0, fontSize: 12 }}>Khách có thể không thấy tin ngay</span> : null}
          <div className={styles.reactions}>
            <button type="button" className={`${styles.btn} ${styles.btnPrimary}`} onClick={() => void staffApi.openDirect(c.id).then((conversation) => { onOpen(conversation.id); onChanged(); }).catch(fail)}><MessageSquarePlus size={14} /> Nhắn tin</button>
            {caps.canCall && c.status === 'active' ? <button type="button" className={styles.btn} aria-label={`Gọi ${c.displayName}`} onClick={() => void staffApi.openDirect(c.id).then((conversation) => startCustomerCall(createBackend('staff'), conversation.id, c.displayName).then(() => onOpen(conversation.id))).catch(fail)}><Phone size={14} /> Gọi</button> : null}
            {caps.canManageGroups && groups.length > 0 ? (
              <SearchableSelect
                options={groups.map((g) => ({ value: g.id, label: g.title ?? 'Nhóm' }))}
                value=""
                placeholder="Thêm vào nhóm"
                clearable={false}
                onChange={(value) => { if (value) void staffApi.updateGroup(value, { addCustomerIds: [c.id] }).then(onChanged).catch(fail); }}
              />
            ) : null}
            {caps.canSendZalo && c.phone && c.verification === 'guest' && c.status === 'active' ? <button type="button" className={styles.btn} onClick={() => void staffApi.zaloInvite(c.id).then((r) => { if (r.sent) { setError(undefined); setNotice(`Đã gửi qua Zalo cho ${c.displayName}`); } else { setError(r.reason); setResend(r.path); } }).catch(fail)}>Gửi qua Zalo</button> : null}
            {caps.canInvite && c.verification === 'guest' && c.status === 'active' && c.canShare ? <button type="button" className={styles.btn} onClick={() => void staffApi.resendLink(c.id).then((r) => setResend(r.path)).catch(fail)}><Link2 size={14} /> {none(c) || c.pending ? 'Gửi lại link' : 'Link mới'}</button> : null}
          </div>
        </div>
      ))}
      {resend && caps.portalOrigin ? (
        <Overlay label="Link mới" onClose={() => setResend(undefined)}>
          <h2 className={styles.title}>Link mới</h2>
          <LinkBox link={`${caps.portalOrigin}${resend}`} caps={caps} />
          <button type="button" className={styles.btn} onClick={() => setResend(undefined)}>Đóng</button>
        </Overlay>
      ) : null}
      {groupDialog ? (
        <Overlay label="Tạo nhóm" onClose={() => setGroupDialog(false)}>
          <h2 className={styles.title}>Tạo nhóm</h2>
          <input className={styles.input} autoFocus aria-label="Tên nhóm" placeholder="Tên nhóm" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} />
          <div className={styles.reactions}>
            <span className={styles.muted}>{selected.length} khách{staffIds.length ? ` · ${staffIds.length} nhân viên` : ''}</span>
            <button type="button" className={styles.btn} onClick={() => setStaffPick(true)}><UserPlus size={14} /> Thêm nhân viên</button>
          </div>
          <button type="button" className={`${styles.btn} ${styles.btnPrimary}`} disabled={!title.trim()} onClick={() => void staffApi.createGroup({ title: title.trim(), customerIds: selected, staffUserIds: staffIds }).then((g) => { setGroupDialog(false); setSelected([]); setTitle(''); setStaffIds([]); onOpen(g.id); onChanged(); }).catch(fail)}>Tạo</button>
          {staffPick ? <PersonPicker meId={meId} title="Thêm nhân viên" multi confirmLabel="Thêm" onConfirm={(ids) => setStaffIds(ids)} onClose={() => setStaffPick(false)} /> : null}
        </Overlay>
      ) : null}
    </div>
  );
}

/**
 * Bảng truy cập NỘI BỘ của một khách (chỉ nhân viên): phụ trách, mức chia sẻ, giao trao đổi, mời đồng nghiệp, ai đã làm gì. Mỗi nút là MỘT thao tác,
 * nút ẩn khi không có quyền (người xem chỉ thấy thông tin).
 */
export function AccessPanel({ customerId, conversationId, meId, canViewAll, onChanged }: { customerId: string; conversationId: string; meId: string; canViewAll: boolean; onChanged: () => void }) {
  const [data, setData] = useState<Awaited<ReturnType<typeof staffApi.access>>>();
  const [picker, setPicker] = useState<'owner' | 'share' | 'invite'>();
  const [error, setError] = useState<string>();
  const load = () => staffApi.access(customerId).then(setData).catch(() => setData(undefined));
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customerId]);
  if (!data) return null;
  const done = (work: Promise<unknown>) => work.then(() => { setError(undefined); void load(); onChanged(); }).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Thao tác không thành công.'));
  const lock = data.canShare ? undefined : 'Chỉ người phụ trách hoặc người quản lý hộp thư mới đổi được';
  return (
    <div style={{ display: 'grid', gap: 6 }}>
      <strong>Phụ trách: {data.ownerName ?? 'Hộp thư chung'}</strong>
      <div className={styles.reactions}>
        {data.canShare || (!data.ownerUserId && canViewAll) ? <button type="button" className={styles.btn} onClick={() => setPicker('owner')}>Chuyển phụ trách</button> : null}
        {data.ownerUserId !== meId && !data.ownerUserId ? <button type="button" className={styles.btn} onClick={() => void done(staffApi.assign(conversationId, meId))}>Nhận về mình</button> : null}
      </div>
      <div className={styles.reactions} role="group" aria-label="Mức chia sẻ">
        {(Object.keys(SHARE_LABELS) as ShareLevel[]).map((level) => (
          <button key={level} type="button" className={styles.chip} aria-pressed={data.shareLevel === level} disabled={Boolean(lock)} title={lock} style={data.shareLevel === level ? { borderColor: 'var(--c-brand)' } : undefined} onClick={() => void done(staffApi.setShareLevel(customerId, level))}>{SHARE_LABELS[level].icon} {SHARE_LABELS[level].label}</button>
        ))}
        <Hint text="Riêng tư: chỉ người phụ trách và người được giao. Phòng ban: cả nhánh đơn vị của người phụ trách. Toàn công ty: mọi nhân viên xem được hộp thư khách. Khách không thấy mục này." />
      </div>
      {data.canShare ? (
        <div className={styles.reactions}>
          <button type="button" className={styles.btn} onClick={() => setPicker('share')}><UserPlus size={14} /> Giao trao đổi</button>
          <button type="button" className={styles.btn} onClick={() => setPicker('invite')}><Users size={14} /> Mời đồng nghiệp</button>
        </div>
      ) : null}
      {data.shares.map((s: CustomerShare) => (
        <div key={s.id} className={styles.bar}>
          <span style={{ flex: 1 }}>{s.granteeType === 'unit' ? 'Đơn vị ' : ''}{s.granteeName}{s.expiresAt ? ` · đến ${new Date(s.expiresAt).toLocaleDateString('vi-VN')}` : ''}{s.note ? ` · ${s.note}` : ''}</span>
          {data.canShare ? <button type="button" className={styles.iconBtn} aria-label={`Thu hồi ${s.granteeName}`} onClick={() => void done(staffApi.unshare(customerId, s.id))}><X size={14} /></button> : null}
        </div>
      ))}
      {data.colleagues.map((c) => (
        <div key={c.userId} className={styles.bar}>
          <span style={{ flex: 1 }}>{c.name}</span>
          {data.canShare || c.userId === meId ? <button type="button" className={styles.iconBtn} aria-label={`Bớt ${c.name}`} onClick={() => void done(staffApi.removeColleague(conversationId, c.userId))}><X size={14} /></button> : null}
        </div>
      ))}
      {data.activity.length > 0 ? (
        <details>
          <summary className={styles.muted}>Lịch sử truy cập</summary>
          {data.activity.slice(0, 8).map((a, i) => <div key={i} className={styles.muted} style={{ fontSize: 12 }}>{a.actorName} · {ACTIVITY[a.action] ?? a.action} · {new Date(a.at).toLocaleString('vi-VN')}</div>)}
        </details>
      ) : null}
      {error ? <p className={styles.err} role="alert">{error}</p> : null}
      {picker === 'owner' ? <PersonPicker meId="" title="Chuyển phụ trách" exclude={data.ownerUserId ? [data.ownerUserId] : []} onConfirm={(ids) => staffApi.assign(conversationId, ids[0]).then(() => { void load(); onChanged(); })} onClose={() => setPicker(undefined)} /> : null}
      {picker === 'share' ? <PersonPicker meId={meId} title="Giao trao đổi" multi withNote confirmLabel="Giao" onConfirm={(ids, extra) => staffApi.share(customerId, { userIds: ids, ...extra }).then(() => { void load(); onChanged(); })} onClose={() => setPicker(undefined)} /> : null}
      {picker === 'invite' ? <PersonPicker meId={meId} title="Mời đồng nghiệp" multi confirmLabel="Mời" exclude={data.colleagues.map((c) => c.userId)} onConfirm={(ids) => staffApi.inviteColleagues(conversationId, ids).then(() => { void load(); onChanged(); })} onClose={() => setPicker(undefined)} /> : null}
    </div>
  );
}

const ACTIVITY: Record<string, string> = {
  'customer.share': 'giao trao đổi',
  'customer.unshare': 'thu hồi giao',
  'conversation.dm': 'nhắn riêng',
  'conversation.invite': 'mời vào hội thoại',
  'conversation.uninvite': 'bớt khỏi hội thoại',
  'customer.share-level': 'đổi mức chia sẻ',
  'conversation.assign': 'chuyển phụ trách',
};

/** Cấu hình Connect của công ty: mặc định đã chạy được, đây chỉ là tuỳ chọn nâng cao (chỉ quản trị thấy nút). */
export function SettingsDialog({ onClose }: { onClose: () => void }) {
  const [value, setValue] = useState<ConnectScopeSettings>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    staffApi.settings().then(setValue).catch(() => setError('Không tải được cài đặt.'));
  }, []);
  const save = (patch: Partial<ConnectScopeSettings>) => staffApi.saveSettings(patch).then(setValue).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không lưu được.'));
  return (
    <Overlay label="Cài đặt Khách hàng" onClose={onClose}>
      <h2 className={styles.title}>Cài đặt</h2>
      {value ? (
        <>
          <label className={styles.field}>
            <span>Khách mới <Hint text="Mức chia sẻ mặc định của khách mới. Người tạo khách là người phụ trách." /></span>
            <SearchableSelect
              options={(Object.keys(SHARE_LABELS) as ShareLevel[]).map((level) => ({ value: level, label: SHARE_LABELS[level].label }))}
              value={value.defaultShareLevel}
              clearable={false}
              hideDropdownSearch
              onChange={(level) => { if (level) void save({ defaultShareLevel: level as ShareLevel }); }}
            />
          </label>
          <label className={styles.reactions}><input type="checkbox" checked={value.ownersMayChangeShare} onChange={(e) => void save({ ownersMayChangeShare: e.target.checked })} /> Người phụ trách tự đổi mức chia sẻ <Hint text="Tắt: chỉ người quản lý hộp thư mới đổi được." /></label>
          <label className={styles.reactions}><input type="checkbox" checked={value.allowGroupDm} onChange={(e) => void save({ allowGroupDm: e.target.checked })} /> Nhắn riêng từ nhóm chung <Hint text="Thành viên một nhóm có khách được nhắn riêng với khách đó." /></label>
          <label className={styles.reactions}><input type="checkbox" checked={value.notifyOwnerOnDm} onChange={(e) => void save({ notifyOwnerOnDm: e.target.checked })} /> Báo người phụ trách khi có người nhắn riêng</label>
          <label className={styles.reactions}><input type="checkbox" checked={value.customerPushPreview} onChange={(e) => void save({ customerPushPreview: e.target.checked })} /> Thông báo cho khách hiện nội dung tin <Hint text="Tắt: khách chỉ thấy có tin mới, không thấy nội dung. Khách tự tắt được riêng." /></label>
        </>
      ) : null}
      {error ? <p className={styles.err} role="alert">{error}</p> : null}
      <button type="button" className={styles.btn} onClick={onClose}>Đóng</button>
    </Overlay>
  );
}

export { Settings as SettingsIcon };
