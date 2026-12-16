'use client';

import type { ConnectLabel, ConnectStaffCapabilities, InternalNote, StaffConversation } from '@enterprise-platform/contracts-connect';
import { Link2, MessageSquarePlus, Phone, Settings, StickyNote } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { createBackend, staffApi } from './connect-api';
import { startCustomerCall } from './customer-call';
import { StaffChatThread } from './staff-chat-thread';
import styles from './connect.module.css';
import { GroupPanel } from './group-panel';
import { AccessPanel, CustomerDirectory, Hint, InviteDialog, SettingsDialog, SHARE_LABELS } from './staff-contact';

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
  /** Điểm vào từ tìm nhanh/menu: tab Khách, hộp "Mời khách" hoặc cài đặt công ty mở sẵn (chỉ mở khi người dùng có quyền). */
  readonly initialView?: 'chats' | 'customers' | 'invite' | 'settings';
}

/**
 * Customer Inbox cho NHÂN VIÊN: hộp thư khách dựng bằng bong bóng và ô soạn của chat nội bộ (`StaffChatThread`), thêm phân công, trạng thái, nhãn, ghi chú nội bộ (chỉ nhân viên thấy)
 * và hộp "Mời khách" (link cá nhân/chung, QR, chia sẻ). Mọi nút ẩn/hiện theo `capabilities`; quyền thật kiểm ở API.
 */
export function CustomerInbox({ meId, initialConversationId, initialView }: Props) {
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
  const [settings, setSettings] = useState(false);
  const [view, setView] = useState<'chats' | 'customers'>(initialView === 'customers' ? 'customers' : 'chats');
  const [entryHandled, setEntryHandled] = useState(false);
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
  // Điểm vào "Mời khách" / "Cài đặt": mở hộp thoại một lần khi đã biết quyền.
  useEffect(() => {
    if (!caps || entryHandled) return;
    setEntryHandled(true);
    if (initialView === 'invite' && caps.canInvite) setInvite(true);
    if (initialView === 'settings' && caps.canConfigure) setSettings(true);
  }, [caps, entryHandled, initialView]);
  useEffect(() => {
    if (!active) return setDetail(undefined);
    staffApi.conversation(active).then(setDetail).catch(() => setDetail(undefined));
    if (caps?.canManage) staffApi.notes(active).then(setNotes).catch(() => setNotes([]));
  }, [active, caps, items]);

  if (!caps) return <div className={styles.root}>{error ? <p className={styles.err} role="alert">{error}</p> : <p className={styles.muted}>Đang tải…</p>}</div>;
  if (!caps.enabled) return <div className={`${styles.root} ${styles.empty}`}>Công ty chưa bật Khách hàng (SVN Connect).</div>;
  if (!caps.canView) return <div className={`${styles.root} ${styles.empty}`}>Bạn chưa có quyền xem hộp thư khách.</div>;
  const act = (work: Promise<unknown>) => work.then(() => loadList()).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Thao tác không thành công.'));

  return (
    <div className={styles.root} style={{ height: '100%' }}>
      <div className={`${styles.shell3} ${active ? styles.hasActive : ''}`}>
        <nav className={styles.list} aria-label="Hộp thư khách">
          <div style={{ padding: 8, display: 'grid', gap: 6 }}>
            <div className={styles.reactions} role="tablist">
              <button type="button" role="tab" aria-selected={view === 'chats'} className={styles.chip} style={view === 'chats' ? { borderColor: 'var(--c-brand)' } : undefined} onClick={() => setView('chats')}>Hội thoại</button>
              <button type="button" role="tab" aria-selected={view === 'customers'} className={styles.chip} style={view === 'customers' ? { borderColor: 'var(--c-brand)' } : undefined} onClick={() => setView('customers')}>Khách</button>
              {caps.canInvite ? <button type="button" className={styles.btn} onClick={() => setInvite(true)}><Link2 size={14} /> Mời khách</button> : null}
              {caps.canConfigure ? <button type="button" className={styles.iconBtn} aria-label="Cài đặt" title="Cài đặt" onClick={() => setSettings(true)}><Settings size={16} /></button> : null}
            </div>
            {view === 'chats' ? (
              <>
                <input className={styles.input} aria-label="Tìm khách" placeholder="Tìm khách, số điện thoại" value={search} onChange={(e) => setSearch(e.target.value)} />
                <div className={styles.reactions} role="tablist">
                  {FILTERS.map((f) => <button key={f.key} type="button" role="tab" aria-selected={filter === f.key} className={styles.chip} style={filter === f.key ? { borderColor: 'var(--c-brand)' } : undefined} onClick={() => setFilter(f.key)}>{f.label}</button>)}
                </div>
              </>
            ) : null}
          </div>
          {error ? <p className={styles.err} role="alert">{error}</p> : null}
          {view === 'customers' ? <CustomerDirectory caps={caps} meId={meId} groups={items.filter((c) => c.kind === 'group')} onOpen={(id) => { setActive(id); setView('chats'); }} onChanged={() => void loadList()} /> : null}
          {view === 'chats' && items.length === 0 ? <div className={styles.empty}>Chưa có hội thoại</div> : null}
          {view === 'chats' ? items.map((c) => (
            <button key={c.id} type="button" className={`${styles.row} ${c.id === active ? styles.rowActive : ''}`} onClick={() => setActive(c.id)}>
              <span className={styles.rowTop}>
                <span className={styles.rowTitle}>{c.title}</span>
                {c.unreadCount > 0 ? <span className={styles.badge}>{c.unreadCount}</span> : null}
              </span>
              <span className={styles.reactions}>
                {c.customer?.verification === 'guest' ? <span className={`${styles.tag} ${styles.tagWarn}`}>Chưa xác minh</span> : null}
                <span className={styles.tag}>{STATUS_LABELS[c.status]}</span>
                {c.kind === 'group' ? <span className={styles.tag}>Nhóm</span> : null}
                {c.kind === 'direct' ? <span className={styles.tag} title={c.customer ? SHARE_LABELS[c.customer.shareLevel].label : undefined}>{c.assignedName ? `Phụ trách: ${c.assignedName}` : 'Hộp thư chung'}{c.customer ? <> {SHARE_LABELS[c.customer.shareLevel].icon}</> : null}</span> : null}
                {c.labels.map((l) => <span key={l.id} className={styles.tag} style={{ borderColor: l.color }}>{l.name}</span>)}
              </span>
              <span className={styles.rowPreview}>{c.lastMessage?.excerpt || (c.lastMessage?.attachmentCount ? 'Tệp đính kèm' : '')}</span>
            </button>
          )) : null}
        </nav>
        {active ? (
          <StaffChatThread key={active} backend={backend} conversationId={active} meId={meId} title={detail?.title ?? 'Hội thoại'} onBack={() => setActive(undefined)} onChanged={() => void loadList()} headerExtra={<>{caps.canCall && detail?.kind === 'direct' ? <button type="button" className={styles.btn} aria-label="Gọi khách" onClick={() => void startCustomerCall(backend, active, detail.title ?? 'khách').catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không gọi được.'))}><Phone size={14} /> Gọi</button> : null}<button type="button" className={`${styles.btn} ${styles.infoBtn}`} aria-expanded={info} onClick={() => setInfo((v) => !v)}>Thông tin</button></>} />
        ) : (
          <div className={styles.empty}>Chọn một hội thoại</div>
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
            {detail.kind === 'direct' && detail.customer ? <AccessPanel customerId={detail.customer.id} conversationId={detail.id} meId={meId} canViewAll={caps.canViewAll} onChanged={() => void loadList()} /> : null}
            {detail.kind === 'group' ? <GroupPanel kind="staff" conversationId={detail.id} meId={meId} people={detail.people} backend={backend} onChanged={() => void loadList()} /> : null}
            {detail.kind === 'group' ? (
              <div style={{ display: 'grid', gap: 6 }}>
                <strong>Khách trong nhóm</strong>
                {detail.people.filter((person) => person.type === 'customer').map((person) => (
                  <div key={person.id} className={styles.bar}>
                    <span style={{ flex: 1 }}>{person.displayName}</span>
                    <button type="button" className={styles.btn} onClick={() => void staffApi.openDirect(person.id).then((conversation) => { setActive(conversation.id); void loadList(); }).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không nhắn riêng được.'))}><MessageSquarePlus size={14} /> Nhắn riêng</button>
                  </div>
                ))}
              </div>
            ) : null}
            {caps.canManage && detail.kind === 'direct' ? (
              <div style={{ display: 'grid', gap: 6 }}>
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
                <strong><StickyNote size={14} /> Ghi chú nội bộ <Hint text="Chỉ nhân viên thấy, khách không bao giờ thấy." /></strong>
                {notes.map((n) => <div key={n.id} className={styles.bar} style={{ display: 'grid' }}><span>{n.body}</span><span style={{ fontSize: 11 }}>{n.authorName} · {new Date(n.createdAt).toLocaleString('vi-VN')}</span></div>)}
                <textarea className={styles.input} rows={2} aria-label="Ghi chú nội bộ" value={noteDraft} onChange={(e) => setNoteDraft(e.target.value)} />
                <button type="button" className={styles.btn} disabled={!noteDraft.trim()} onClick={() => void staffApi.addNote(detail.id, noteDraft.trim()).then((n) => { setNotes([n, ...notes]); setNoteDraft(''); })}>Lưu ghi chú</button>
              </div>
            ) : null}
          </aside>
        ) : null}
      </div>
      {invite ? <InviteDialog caps={caps} onClose={() => setInvite(false)} onOpenConversation={(id) => { setActive(id); setView('chats'); void loadList(); }} /> : null}
      {settings ? <SettingsDialog onClose={() => setSettings(false)} /> : null}
    </div>
  );
}
