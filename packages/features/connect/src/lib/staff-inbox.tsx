'use client';

import type { ConnectLabel, ConnectStaffCapabilities, CreateInvitationResponse, InternalNote, StaffConversation, StaffInvitation } from '@enterprise-platform/contracts-connect';
import { Copy, Link2, QrCode, Share2, StickyNote, Trash2, UserMinus, UserPlus } from 'lucide-react';
import QRCode from 'qrcode';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { createBackend, staffApi } from './connect-api';
import { ConnectThread } from './connect-thread';
import styles from './connect.module.css';

const STATUS_LABELS = { open: 'Đang mở', pending: 'Chờ khách', resolved: 'Đã xử lý' } as const;
const FILTERS: ReadonlyArray<{ key: string; label: string; query: Record<string, string> }> = [
  { key: 'all', label: 'Tất cả', query: {} },
  { key: 'mine', label: 'Của tôi', query: { assignee: 'me' } },
  { key: 'free', label: 'Chưa phân công', query: { assignee: 'unassigned' } },
  { key: 'unread', label: 'Chưa đọc', query: { unread: 'true' } },
];

interface Props {
  /** Mã người dùng hiện tại (để nhận tin của mình và nút "Nhận về mình"). */
  readonly meId: string;
  readonly initialConversationId?: string;
}

/**
 * Customer Inbox cho NHÂN VIÊN: hộp thư khách dùng chung khung chat với cổng khách (`ConnectThread`), thêm phân công, trạng thái, nhãn, ghi chú nội bộ (chỉ nhân viên thấy)
 * và hộp "Mời khách" (link cá nhân/chung, QR, chia sẻ). Mọi nút ẩn/hiện theo `capabilities`; quyền thật kiểm ở API.
 */
export function CustomerInbox({ meId, initialConversationId }: Props) {
  const backend = useMemo(() => createBackend('staff'), []);
  const [caps, setCaps] = useState<ConnectStaffCapabilities>();
  const [filter, setFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [items, setItems] = useState<StaffConversation[]>([]);
  const [active, setActive] = useState<string | undefined>(initialConversationId);
  const [detail, setDetail] = useState<StaffConversation>();
  const [labels, setLabels] = useState<ConnectLabel[]>([]);
  const [notes, setNotes] = useState<InternalNote[]>([]);
  const [noteDraft, setNoteDraft] = useState('');
  const [invite, setInvite] = useState(false);
  const [info, setInfo] = useState(false);
  const [error, setError] = useState<string>();

  const loadList = useCallback(async () => {
    try {
      const query = { ...(FILTERS.find((f) => f.key === filter)?.query ?? {}), ...(search.trim() ? { q: search.trim() } : {}) };
      setItems((await staffApi.inbox(query)).items);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không tải được hộp thư khách.');
    }
  }, [filter, search]);

  useEffect(() => {
    staffApi.capabilities().then(setCaps).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không tải được quyền.'));
    staffApi.labels().then(setLabels).catch(() => undefined);
  }, []);
  useEffect(() => {
    if (caps?.canView) void loadList();
  }, [caps, loadList]);
  useEffect(() => {
    if (!active) return setDetail(undefined);
    staffApi.conversation(active).then(setDetail).catch(() => setDetail(undefined));
    if (caps?.canManage) staffApi.notes(active).then(setNotes).catch(() => setNotes([]));
  }, [active, caps, items]);

  if (!caps) return <div className={styles.root}>{error ? <p className={styles.err} role="alert">{error}</p> : <p className={styles.muted}>Đang tải…</p>}</div>;
  if (!caps.enabled) return <div className={`${styles.root} ${styles.empty}`}>Công ty chưa được bật tính năng Khách hàng (SVN Connect). Liên hệ quản trị hệ thống.</div>;
  if (!caps.canView) return <div className={`${styles.root} ${styles.empty}`}>Bạn chưa được cấp quyền xem hộp thư khách.</div>;
  const act = (work: Promise<unknown>) => work.then(() => loadList()).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Thao tác không thành công.'));

  return (
    <div className={styles.root} style={{ height: '100%' }}>
      <div className={`${styles.shell3} ${active ? styles.hasActive : ''}`}>
        <nav className={styles.list} aria-label="Hộp thư khách">
          <div style={{ padding: 8, display: 'grid', gap: 6 }}>
            <input className={styles.input} aria-label="Tìm khách" placeholder="Tìm khách, số điện thoại" value={search} onChange={(e) => setSearch(e.target.value)} />
            <div className={styles.reactions} role="tablist">
              {FILTERS.map((f) => <button key={f.key} type="button" role="tab" aria-selected={filter === f.key} className={styles.chip} style={filter === f.key ? { borderColor: 'var(--c-brand)' } : undefined} onClick={() => setFilter(f.key)}>{f.label}</button>)}
            </div>
            {caps.canInvite ? <button type="button" className={styles.btn} onClick={() => setInvite(true)}><Link2 size={14} /> Mời khách</button> : null}
          </div>
          {error ? <p className={styles.err} role="alert">{error}</p> : null}
          {items.length === 0 ? <div className={styles.empty}>Chưa có hội thoại nào.</div> : null}
          {items.map((c) => (
            <button key={c.id} type="button" className={`${styles.row} ${c.id === active ? styles.rowActive : ''}`} onClick={() => setActive(c.id)}>
              <span className={styles.rowTop}>
                <span className={styles.rowTitle}>{c.title}</span>
                {c.unreadCount > 0 ? <span className={styles.badge}>{c.unreadCount}</span> : null}
              </span>
              <span className={styles.reactions}>
                {c.customer?.verification === 'guest' ? <span className={`${styles.tag} ${styles.tagWarn}`}>Chưa xác minh</span> : null}
                <span className={styles.tag}>{STATUS_LABELS[c.status]}</span>
                {c.kind === 'group' ? <span className={styles.tag}>Nhóm</span> : null}
                {c.assignedName ? <span className={styles.tag}>{c.assignedName}</span> : null}
                {c.labels.map((l) => <span key={l.id} className={styles.tag} style={{ borderColor: l.color }}>{l.name}</span>)}
              </span>
              <span className={styles.rowPreview}>{c.lastMessage?.excerpt || (c.lastMessage?.attachmentCount ? 'Tệp đính kèm' : '')}</span>
            </button>
          ))}
        </nav>
        {active ? (
          <ConnectThread key={active} backend={backend} conversationId={active} meId={meId} title={detail?.title ?? 'Hội thoại'} onBack={() => setActive(undefined)} onChanged={() => void loadList()} headerExtra={<button type="button" className={`${styles.btn} ${styles.infoBtn}`} aria-expanded={info} onClick={() => setInfo((v) => !v)}>Thông tin</button>} />
        ) : (
          <div className={styles.empty}>Chọn một hội thoại để trả lời khách.</div>
        )}
        {active && detail ? (
          <aside className={`${styles.aside} ${info ? styles.asideOpen : ''}`} aria-label="Thông tin khách">
            {detail.customer ? (
              <div style={{ display: 'grid', gap: 2 }}>
                <strong>{detail.customer.displayName}</strong>
                {detail.customer.verification === 'guest' ? <span className={`${styles.tag} ${styles.tagWarn}`}>Chưa xác minh số điện thoại</span> : <span className={styles.tag}>Đã xác minh</span>}
                {detail.customer.phone ? <span className={styles.muted}>{detail.customer.phone}{detail.customer.phoneVerified ? '' : ' (chưa xác minh)'}</span> : null}
                {caps.canManage ? (
                  <button type="button" className={styles.btn} onClick={() => void act(staffApi.setCustomerStatus(detail.customer?.id ?? '', detail.customer?.status === 'blocked' ? 'active' : 'blocked'))}>
                    {detail.customer.status === 'blocked' ? 'Bỏ chặn khách' : 'Chặn khách'}
                  </button>
                ) : null}
              </div>
            ) : null}
            {caps.canManage && detail.kind === 'direct' ? (
              <div style={{ display: 'grid', gap: 6 }}>
                <strong>Phụ trách: {detail.assignedName ?? 'chưa phân công'}</strong>
                <div className={styles.reactions}>
                  {detail.assignedUserId !== meId ? <button type="button" className={styles.btn} onClick={() => void act(staffApi.assign(detail.id, meId))}><UserPlus size={14} /> Nhận về mình</button> : null}
                  {detail.assignedUserId ? <button type="button" className={styles.btn} onClick={() => void act(staffApi.assign(detail.id, null))}><UserMinus size={14} /> Trả về hộp chung</button> : null}
                </div>
                <strong>Trạng thái</strong>
                <div className={styles.reactions}>
                  {(Object.keys(STATUS_LABELS) as Array<keyof typeof STATUS_LABELS>).map((s) => (
                    <button key={s} type="button" className={styles.chip} aria-pressed={detail.status === s} style={detail.status === s ? { borderColor: 'var(--c-brand)' } : undefined} onClick={() => void act(staffApi.setStatus(detail.id, s))}>{STATUS_LABELS[s]}</button>
                  ))}
                </div>
                {labels.length > 0 ? (
                  <>
                    <strong>Nhãn</strong>
                    <div className={styles.reactions}>
                      {labels.map((l) => {
                        const on = detail.labels.some((x) => x.id === l.id);
                        return <button key={l.id} type="button" className={styles.chip} aria-pressed={on} style={on ? { borderColor: l.color } : undefined} onClick={() => void act(staffApi.setLabels(detail.id, on ? detail.labels.filter((x) => x.id !== l.id).map((x) => x.id) : [...detail.labels.map((x) => x.id), l.id]))}>{l.name}</button>;
                      })}
                    </div>
                  </>
                ) : null}
              </div>
            ) : null}
            {caps.canManage ? (
              <div style={{ display: 'grid', gap: 6 }}>
                <strong><StickyNote size={14} /> Ghi chú nội bộ</strong>
                <span className={styles.muted} style={{ fontSize: 12 }}>Chỉ nhân viên thấy, khách không bao giờ thấy.</span>
                {notes.map((n) => <div key={n.id} className={styles.bar} style={{ display: 'grid' }}><span>{n.body}</span><span style={{ fontSize: 11 }}>{n.authorName} · {new Date(n.createdAt).toLocaleString('vi-VN')}</span></div>)}
                <textarea className={styles.input} rows={2} aria-label="Ghi chú nội bộ" value={noteDraft} onChange={(e) => setNoteDraft(e.target.value)} />
                <button type="button" className={styles.btn} disabled={!noteDraft.trim()} onClick={() => void staffApi.addNote(detail.id, noteDraft.trim()).then((n) => { setNotes([n, ...notes]); setNoteDraft(''); })}>Lưu ghi chú</button>
              </div>
            ) : null}
          </aside>
        ) : null}
      </div>
      {invite ? <InviteDialog portalOrigin={caps.portalOrigin} tenantCode={undefined} onClose={() => setInvite(false)} /> : null}
    </div>
  );
}

function InviteDialog({ portalOrigin, onClose }: { portalOrigin: string | null; tenantCode: string | undefined; onClose: () => void }) {
  const [mode, setMode] = useState<'personal' | 'shared'>('personal');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [created, setCreated] = useState<CreateInvitationResponse>();
  const [qr, setQr] = useState<string>();
  const [list, setList] = useState<StaffInvitation[]>([]);
  const [error, setError] = useState<string>();
  useEffect(() => {
    staffApi.invitations().then(setList).catch(() => undefined);
  }, [created]);
  const link = created && portalOrigin ? `${portalOrigin}${created.path}` : undefined;
  useEffect(() => {
    if (link) void QRCode.toDataURL(link, { margin: 1, width: 240 }).then(setQr);
  }, [link]);
  const canShare = typeof navigator !== 'undefined' && 'share' in navigator;
  return (
    <div role="dialog" aria-modal="true" aria-label="Mời khách" className={styles.root} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }} style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.45)', display: 'grid', placeItems: 'center', padding: 16, zIndex: 50 }}>
      <div className={styles.card} style={{ width: 'min(30rem, 100%)', maxHeight: '90dvh', overflow: 'auto' }}>
        <h2 className={styles.title}>Mời khách</h2>
        {!portalOrigin ? <p className={styles.err} role="alert">Chưa cấu hình địa chỉ cổng khách (CONNECT_PORTAL_ORIGIN), nên chưa dựng được link.</p> : null}
        <div className={styles.reactions}>
          <button type="button" className={styles.chip} aria-pressed={mode === 'personal'} onClick={() => setMode('personal')}>Link cá nhân (dùng một lần)</button>
          <button type="button" className={styles.chip} aria-pressed={mode === 'shared'} onClick={() => setMode('shared')}>Link/QR chung của công ty</button>
        </div>
        {mode === 'personal' ? (
          <>
            <label className={styles.field}><span>Tên khách (điền sẵn cho khách)</span><input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} /></label>
            <label className={styles.field}><span>Số điện thoại (tuỳ chọn, chỉ để liên hệ)</span><input value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" /></label>
          </>
        ) : <p className={styles.muted}>Ai quét cũng tạo một hội thoại mới vào hộp thư chung, chưa phân công. Thu hồi bất cứ lúc nào.</p>}
        {error ? <p className={styles.err} role="alert">{error}</p> : null}
        <button type="button" className={`${styles.btn} ${styles.btnPrimary}`} onClick={() => void staffApi.createInvitation(mode === 'shared' ? { shared: true, label: 'Link chung' } : { inviteeName: name, inviteePhone: phone || undefined, label: name, expiresInHours: 72 }).then(setCreated).catch((e: unknown) => setError(e instanceof Error ? e.message : 'Không tạo được lời mời.'))}>Tạo link</button>
        {link ? (
          <div style={{ display: 'grid', gap: 8 }}>
            <input className={styles.input} readOnly value={link} aria-label="Link mời" onFocus={(e) => e.currentTarget.select()} />
            <div className={styles.reactions}>
              <button type="button" className={styles.btn} onClick={() => void navigator.clipboard?.writeText(link)}><Copy size={14} /> Sao chép</button>
              {canShare ? <button type="button" className={styles.btn} onClick={() => void navigator.share({ title: 'Mời trao đổi', url: link })}><Share2 size={14} /> Chia sẻ</button> : null}
            </div>
            {qr ? <><img src={qr} alt="Mã QR lời mời" width={240} height={240} style={{ justifySelf: 'center' }} /><a className={styles.btn} href={qr} download="svn-connect-qr.png"><QrCode size={14} /> Tải QR (PNG)</a></> : null}
            <p className={styles.muted} style={{ fontSize: 12 }}>Link chỉ hiện một lần này. Gửi qua Zalo, Messenger hay bất kỳ ứng dụng nào.</p>
          </div>
        ) : null}
        <strong>Lời mời đã tạo</strong>
        {list.slice(0, 8).map((i) => (
          <div key={i.id} className={styles.bar}>
            <span style={{ flex: 1 }}>{i.shared ? 'Link chung' : (i.inviteeName ?? (i.label || 'Không tên'))} · …{i.codeHint} · {i.state === 'active' ? `đã dùng ${i.usedCount}` : i.state}</span>
            {i.state === 'active' ? <button type="button" className={styles.iconBtn} aria-label="Thu hồi" onClick={() => void staffApi.revokeInvitation(i.id).then(() => staffApi.invitations().then(setList))}><Trash2 size={14} /></button> : null}
          </div>
        ))}
        <button type="button" className={styles.btn} onClick={onClose}>Đóng</button>
      </div>
    </div>
  );
}
