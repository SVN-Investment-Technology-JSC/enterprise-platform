'use client';

import {
  CONNECT_PERSONAL_PRIVACY_NOTE,
  CONNECT_PERSONAL_SPACE_NAME,
  connectPersonalRelayNote,
  type ConnectConversationView,
  type ConnectPersonalChatItem,
  type ConnectPersonalEventItem,
  type ConnectPersonalFriendsResponse,
  type ConnectPersonalHome,
} from '@enterprise-platform/contracts-connect';
import { Calendar, Notebook, Users } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { createBackend } from '../connect-api';
import { useCustomerCall } from '../call/customer-call';
import { ConnectThread } from '../connect-thread';
import { GroupEventCardView, GroupEventIcon } from '../group-events';
import { GroupInviteLinkSheet } from '../group-invite-link';
import { groupW3Api } from '../w3-api';
import { AddFriendSheet, FriendsSection } from './friends-section';
import { personalApi } from './personal-api';
import { ConnectPersonalCalls, usePersonalRealtime } from './personal-calls';
import { PersonalDiary } from './personal-diary';
import { PersonalAvatar, PersonalGate, PersonalTop, personalErrorText, shortDate, usePersonalSession } from './personal-parts';
import p from './personal.module.css';

type View =
  | { readonly kind: 'list' }
  | { readonly kind: 'thread'; readonly conversationId: string }
  | { readonly kind: 'new' }
  | { readonly kind: 'invite'; readonly conversationId: string; readonly title: string }
  | { readonly kind: 'add-friend' }
  | { readonly kind: 'friends' }
  | { readonly kind: 'calendar' }
  | { readonly kind: 'diary' };

const fold = (value: string) => value.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase();

/** Một dòng như mẫu màn 19: ảnh, tên đậm + "6 người", dòng xem trước (hoặc "🎉 Sự kiện: … 24/2"), số chưa đọc. */
function ChatRow({ item, onOpen }: { readonly item: ConnectPersonalChatItem; readonly onOpen: () => void }) {
  const preview = item.upcomingEvent ? (
    <><GroupEventIcon name={item.upcomingEvent.icon} /> Sự kiện: {item.upcomingEvent.title} {shortDate(item.upcomingEvent.date)}</>
  ) : (item.lastMessagePreview ?? 'Chưa có tin nhắn');
  return (
    <button type="button" className={p.row} onClick={onOpen}>
      <PersonalAvatar name={item.title} url={item.avatarUrl} seed={item.conversationId} />
      <span className={p.rowText}>
        <span>
          <b>{item.title}</b>
          {item.kind === 'group' ? <span className={p.tag}>{item.memberCount} người</span> : null}
          {item.readOnly ? <span className={`${p.tag} ${p.tagE}`}>Chỉ xem lại</span> : null}
        </span>
        <span className={p.mut}>{preview}</span>
      </span>
      {item.unread > 0 ? <span className={p.badge}>{item.unread > 99 ? '99+' : item.unread}</span> : null}
    </button>
  );
}

/** "Tạo nhóm" của vùng cá nhân: tên + chọn bạn bè; sau khi tạo mở luôn "Mời vào nhóm" (QR/link có truy vết, mẫu màn 20). */
function NewPersonalGroup({ maxMembers, onClose, onCreated }: { readonly maxMembers: number; readonly onClose: () => void; readonly onCreated: (group: ConnectConversationView) => void }) {
  const [title, setTitle] = useState('');
  const [friends, setFriends] = useState<ConnectPersonalFriendsResponse['friends']>([]);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [approval, setApproval] = useState(true);
  const [membersInvite, setMembersInvite] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    personalApi.friends().then((value) => setFriends(value.friends)).catch(() => undefined);
  }, []);
  const toggle = (id: string) => setPicked((old) => {
    const next = new Set(old);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
  const create = () => {
    setBusy(true);
    setError(undefined);
    personalApi
      .createGroup({ title: title.trim(), friendIds: [...picked], joinApproval: approval, membersInvite })
      .then(onCreated)
      .catch((cause: unknown) => setError(personalErrorText(cause, 'Không tạo được nhóm.')))
      .finally(() => setBusy(false));
  };
  return (
    <div className={p.root} role="dialog" aria-label="Tạo nhóm">
      <PersonalTop title="Nhóm mới" onBack={onClose} right={<button type="button" disabled={busy || !title.trim()} onClick={create}>Tạo</button>} />
      <div className={p.body}>
        <label className={p.label} htmlFor="p-group-title">Tên nhóm</label>
        <input id="p-group-title" className={p.input} maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="VD. Lớp 12A – K2005" />
        <p className={p.section}>Thêm bạn bè ({picked.size}/{Math.max(maxMembers - 1, 0)})</p>
        {friends.length === 0 ? <p className={p.mut}>Chưa có bạn bè. Tạo nhóm rồi mời mọi người bằng QR / link.</p> : null}
        {friends.map((friend) => (
          <label key={friend.id} className={p.row} style={{ cursor: 'pointer' }}>
            <input type="checkbox" checked={picked.has(friend.id)} onChange={() => toggle(friend.id)} disabled={!picked.has(friend.id) && picked.size >= maxMembers - 1} />
            <PersonalAvatar name={friend.displayName} url={friend.avatarUrl} seed={friend.id} />
            <span className={p.rowText}><span>{friend.displayName}</span></span>
          </label>
        ))}
        <label className={p.check}><input type="checkbox" checked={approval} onChange={(e) => setApproval(e.target.checked)} /> Admin duyệt trước khi vào (người vào bằng link)</label>
        <label className={p.check}><input type="checkbox" checked={membersInvite} onChange={(e) => setMembersInvite(e.target.checked)} /> Cho thành viên mời thêm (link của thành viên luôn phải duyệt)</label>
        {error ? <p className={p.err} role="alert">{error}</p> : null}
        <button type="button" className={p.btn} disabled={busy || !title.trim()} onClick={create}>＋ Tạo nhóm</button>
      </div>
    </div>
  );
}

/** "Lịch cá nhân" (mẫu màn 23: sự kiện hiện ở lịch nhóm VÀ lịch cá nhân của từng người): sự kiện sắp tới của mọi nhóm cá nhân, RSVP ngay tại đây. */
function PersonalCalendar({ onBack, onOpenGroup }: { readonly onBack: () => void; readonly onOpenGroup: (conversationId: string) => void }) {
  const [items, setItems] = useState<ConnectPersonalEventItem[]>();
  const [error, setError] = useState<string>();
  const load = useCallback(() => {
    personalApi.events(true).then(setItems).catch((cause: unknown) => setError(personalErrorText(cause, 'Không tải được lịch.')));
  }, []);
  useEffect(load, [load]);
  const api = useMemo(() => groupW3Api('customer'), []);
  return (
    <div className={p.root}>
      <PersonalTop title={<><Calendar size={16} aria-hidden="true" style={{ verticalAlign: 'middle' }} /> Lịch cá nhân</>} onBack={onBack} />
      <div className={p.body}>
        {error ? <p className={p.err} role="alert">{error}</p> : null}
        {items && items.length === 0 ? <p className={p.mut}>Chưa có sự kiện sắp tới. Tạo sự kiện trong nhóm bằng nút <Calendar size={13} aria-hidden="true" style={{ verticalAlign: 'middle' }} /> ở đầu khung chat nhóm.</p> : null}
        {items?.map(({ event, groupTitle }) => (
          <div key={event.id}>
            <button type="button" className={p.link} onClick={() => onOpenGroup(event.conversationId)}>{groupTitle}</button>
            <GroupEventCardView
              event={event}
              onRsvp={(response) => void api.rsvp(event.conversationId, event.id, response).then(load).catch((cause: unknown) => setError(personalErrorText(cause, 'Không trả lời được.')))}
              onContribute={(value) => void api.contribute(event.conversationId, event.id, value).then(load).catch(() => undefined)}
            />
          </div>
        ))}
      </div>
    </div>
  );
}

/** Khung chat của vùng cá nhân: dùng lại nguyên `ConnectThread` (thẻ cá nhân cho `chat/*`); chat bạn bè hiện tên bạn. */
function PersonalThread({ conversationId, title, meId, onBack, onChanged, relayDays, callsEnabled }: {
  readonly conversationId: string;
  readonly title: string | null;
  readonly meId: string;
  readonly onBack: () => void;
  readonly onChanged: () => void;
  readonly relayDays: number;
  /** Super admin đang bật gọi cá nhân (lấy từ phiên cá nhân). */
  readonly callsEnabled: boolean;
}) {
  const backend = useMemo(() => createBackend('customer'), []);
  const call = useCustomerCall();
  const [conversation, setConversation] = useState<ConnectConversationView>();
  const [error, setError] = useState<string>();
  const [epoch, setEpoch] = useState(0);
  useEffect(() => {
    personalApi.conversation(conversationId).then(setConversation).catch((cause: unknown) => setError(personalErrorText(cause, 'Không mở được cuộc trò chuyện.')));
  }, [conversationId]);
  // Realtime vùng cá nhân (socket thẻ cá nhân): có tin mới thì tải lại khung chat (theo dõi tin cuối); vẫn có tải lại dự phòng thưa trong hook.
  const [last, setLast] = useState<string | null>(null);
  usePersonalRealtime(() => {
    void personalApi.conversation(conversationId).then((value) => {
      if (value.lastMessageAt !== last) {
        setLast(value.lastMessageAt);
        if (last !== null) setEpoch((n) => n + 1);
      }
    }).catch(() => undefined);
  });
  if (error) return <div className={p.root}><PersonalTop title="Cá nhân" onBack={onBack} /><div className={p.body}><p className={p.err} role="alert">{error}</p></div></div>;
  if (!conversation) return <div className={p.root}><PersonalTop title="Cá nhân" onBack={onBack} /><div className={p.body}><p className={p.mut}>Đang mở…</p></div></div>;
  const shown = title ? { ...conversation, title } : conversation;
  // Nút gọi chỉ hiện khi vùng cá nhân bật gọi; gọi thẳng qua bộ điều khiển cuộc gọi cá nhân (màn hình gọi xanh dùng chung).
  const onCall = call?.enabled && callsEnabled ? (mode: 'voice' | 'video') => void call.controller.start(conversationId, mode === 'video' ? 'video' : 'audio') : undefined;
  return (
    <div className={`${p.root} ${p.thread}`}>
      <div className={p.note}>{connectPersonalRelayNote(relayDays)} Tải về để giữ trên máy của bạn.</div>
      <ConnectThread key={`${conversationId}:${epoch}`} backend={backend} conversation={shown} meId={meId} tenantName={CONNECT_PERSONAL_SPACE_NAME} personalCalls onCall={onCall} onBack={onBack} onChanged={onChanged} onLeft={onBack} />
    </div>
  );
}

/**
 * VÙNG "CÁ NHÂN" (khe `personalSpace` của cổng khách — dưới "Công việc | Cá nhân" của tab Chat, phần W1; mẫu màn 19): nhóm cá nhân và chat với bạn bè, "＋ Tạo nhóm /
 * Mời bạn bè", lối vào Bạn bè / Lịch / Nhật ký, câu cam kết tách biệt dữ liệu công ty. Mở hội thoại dùng lại `ConnectThread`; nhóm có đủ link mời có truy vết, cây
 * người mời, sự kiện của W3. `query`: ô tìm kiếm của cổng (lọc danh sách). Gọi thoại/video trong vùng cá nhân CHƯA có (xem tài liệu W7).
 */
export function PersonalSpace({ query = '', initialConversationId, onOpenConversation }: { readonly query?: string; readonly initialConversationId?: string; readonly onOpenConversation?: (conversationId: string | null) => void }) {
  const state = usePersonalSession(true);
  const [home, setHome] = useState<ConnectPersonalHome>();
  const [error, setError] = useState<string>();
  const [view, setViewState] = useState<View>(initialConversationId ? { kind: 'thread', conversationId: initialConversationId } : { kind: 'list' });
  const setView = (next: View) => {
    setViewState(next);
    onOpenConversation?.(next.kind === 'thread' ? next.conversationId : null);
  };
  const reload = useCallback(() => {
    personalApi.home().then((value) => { setHome(value); setError(undefined); }).catch((cause: unknown) => setError(personalErrorText(cause, 'Không tải được vùng Cá nhân.')));
  }, []);
  useEffect(() => {
    if (state.kind === 'ready') reload();
  }, [state.kind, reload]);
  usePersonalRealtime(() => void (state.kind === 'ready' && view.kind === 'list' && reload()));
  const settings = state.kind === 'ready' ? state.session.settings : null;
  const meId = state.kind === 'ready' ? state.session.profile.id : '';
  const meName = state.kind === 'ready' ? state.session.profile.displayName : 'Bạn';
  const shown = useMemo(() => {
    const q = fold(query.trim());
    return (home?.chats ?? []).filter((c) => !q || fold(c.title).includes(q));
  }, [home, query]);

  const body = () => {
    if (view.kind === 'thread') {
      const item = home?.chats.find((c) => c.conversationId === view.conversationId);
      return <PersonalThread conversationId={view.conversationId} title={item?.kind === 'friend' ? item.title : null} meId={meId} relayDays={settings?.relayTtlDays ?? 7} callsEnabled={settings?.callsEnabled !== false} onBack={() => { setView({ kind: 'list' }); reload(); }} onChanged={reload} />;
    }
    if (view.kind === 'new') {
      return <NewPersonalGroup maxMembers={settings?.groupMaxMembers ?? 200} onClose={() => setView({ kind: 'list' })} onCreated={(group) => { reload(); setView({ kind: 'invite', conversationId: group.id, title: group.title ?? 'Nhóm' }); }} />;
    }
    if (view.kind === 'invite') {
      return <GroupInviteLinkSheet side="customer" conversationId={view.conversationId} groupTitle={view.title} meName={meName} onClose={() => setView({ kind: 'thread', conversationId: view.conversationId })} />;
    }
    if (view.kind === 'add-friend') return <AddFriendSheet meName={meName} onClose={() => { setView({ kind: 'list' }); reload(); }} onChanged={reload} />;
    if (view.kind === 'friends') {
      return (
        <div className={p.root}>
          <PersonalTop title={<><Users size={16} aria-hidden="true" style={{ verticalAlign: 'middle' }} /> Bạn bè</>} onBack={() => { setView({ kind: 'list' }); reload(); }} />
          <FriendsSection onOpenChat={(id) => setView({ kind: 'thread', conversationId: id })} />
        </div>
      );
    }
    if (view.kind === 'calendar') return <PersonalCalendar onBack={() => setView({ kind: 'list' })} onOpenGroup={(id) => setView({ kind: 'thread', conversationId: id })} />;
    if (view.kind === 'diary') return <PersonalDiary maxImages={settings?.diaryMaxImages ?? 9} onBack={() => setView({ kind: 'list' })} />;
    return (
      <div className={p.body}>
        <div className={p.chips} role="toolbar" aria-label="Cá nhân">
          <button type="button" className={p.chip} onClick={() => setView({ kind: 'friends' })}><Users size={14} aria-hidden="true" style={{ verticalAlign: 'middle' }} /> Bạn bè{home ? ` (${home.friendCount})` : ''}{home && home.incomingRequests > 0 ? <span className={p.badge} style={{ marginLeft: 6 }}>{home.incomingRequests}</span> : null}</button>
          <button type="button" className={p.chip} onClick={() => setView({ kind: 'calendar' })}><Calendar size={14} aria-hidden="true" style={{ verticalAlign: 'middle' }} /> Lịch</button>
          <button type="button" className={p.chip} onClick={() => setView({ kind: 'diary' })}><Notebook size={14} aria-hidden="true" style={{ verticalAlign: 'middle' }} /> Nhật ký</button>
        </div>
        {error ? <p className={p.err} role="alert">{error}</p> : null}
        {!home && !error ? <p className={p.mut}>Đang tải…</p> : null}
        {shown.map((item) => <ChatRow key={item.conversationId} item={item} onOpen={() => setView({ kind: 'thread', conversationId: item.conversationId })} />)}
        {home && home.chats.length === 0 ? <p className={p.mut}>Chưa có nhóm hay bạn bè. Tạo nhóm gia đình, lớp, hội bạn… hoặc mời bạn bè.</p> : null}
        {home && home.chats.length > 0 && shown.length === 0 ? <p className={p.mut}>Không thấy nhóm nào khớp “{query.trim()}”.</p> : null}
        <button type="button" className={p.btn} style={{ marginTop: 14 }} onClick={() => setView({ kind: 'new' })}>＋ Tạo nhóm / Mời bạn bè</button>
        <button type="button" className={`${p.btn} ${p.btnO}`} onClick={() => setView({ kind: 'add-friend' })}>＋ Thêm bạn bè</button>
        <p className={p.mut}>{CONNECT_PERSONAL_PRIVACY_NOTE}</p>
      </div>
    );
  };

  return (
    // Cuộc gọi cá nhân (khách ↔ khách): màn gọi xanh dùng chung + chuông qua socket thẻ cá nhân, chỉ trong khu Cá nhân (không đè nút gọi của khu doanh nghiệp).
    <ConnectPersonalCalls {...(meId ? { me: meId } : {})}>
      <section className={p.root} aria-label="Không gian cá nhân">
        <PersonalGate state={state}>{body()}</PersonalGate>
      </section>
    </ConnectPersonalCalls>
  );
}

/** Trang riêng `/ca-nhan` và `/ca-nhan/chat/<id>` (mở từ thông báo đẩy `tenantCode = ca-nhan`) khi cổng chưa có vỏ Công việc | Cá nhân của W1. */
export function PersonalPortalPage({ conversationId, navigate }: { readonly conversationId?: string; readonly navigate: (path: string) => void }) {
  return (
    <main className={p.page}>
      <PersonalTop title={<><Users size={16} aria-hidden="true" style={{ verticalAlign: 'middle' }} /> {CONNECT_PERSONAL_SPACE_NAME}</>} onBack={() => navigate('/')} />
      <PersonalSpace initialConversationId={conversationId} />
    </main>
  );
}
