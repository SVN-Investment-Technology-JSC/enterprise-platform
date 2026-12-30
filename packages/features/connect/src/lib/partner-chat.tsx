'use client';

import {
  CONNECT_PARTNER_ACCEPT_PATH,
  parseConnectInviteInput,
  parsePartnerAcceptHash,
  parsePartnerItemId,
  partnerItemId,
  type ConnectConversationView,
  type ParsedConnectInvite,
  type PartnerInvitePreview,
  type PartnerJoinResponse,
  type PartnerTenant,
} from '@enterprise-platform/contracts-connect';
import { UserPlus, Users } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { usePartnerCallStarter } from './call/partner-call';
import { ConnectApiError, createBackend, partnerFetcher, pushCustomerApiBridge, staffApi } from './connect-api';
import { ConnectThread } from './connect-thread';
import { partnerChatHash } from './customer-chat-link';
import { shownTitle } from './customer-conversation-actions';
import { CxThemeScope } from './customer-theme';
import { InviteColleaguesSheet } from './invite-colleagues';
import { bumpCustomerListItem } from './list-bump';
import { CustomerMeetingRoom } from './meetings/customer-meeting-room';
import { CustomerMeetingsPage } from './meetings/customer-meetings-page';
import { NewCustomerGroupSheet } from './new-customer-group';
import { partnerApi } from './partner-api';
import { brandInitials, Dialog } from './ui-parts';
import ui from './ui.module.css';

/**
 * Giao diện ERP khi người dùng ERP là KHÁCH của doanh nghiệp khác bằng chính tài khoản ERP (docs/connect-tai-khoan-erp.md): khung chat phía khách (`ConnectThread` +
 * cầu nối `partner/<mã-dn>`), hộp "Nhập link mời", trang nhận lời mời `/connect/nhan-loi-moi#<mã-dn>/<moi|chung|nhom>/<mã>`. Hội thoại hiện lẫn với khách khác trong
 * tab Khách hàng, chỉ tên (không nhãn riêng).
 */

let portalOriginPromise: Promise<string | null> | null = null;
/** Địa chỉ cổng khách (để link mời đồng nghiệp/nhóm tạo trong ERP trỏ đúng cổng khách). */
function portalOrigin(): Promise<string | null> {
  portalOriginPromise ??= staffApi.capabilities().then((caps) => caps.portalOrigin ?? null).catch(() => {
    portalOriginPromise = null;
    return null;
  });
  return portalOriginPromise;
}

/**
 * Vùng gọi API khách qua cầu nối của MỘT doanh nghiệp: mở cầu nối trước rồi mới dựng nội dung (các thành phần phía khách gọi API ngay khi dựng), đóng khi rời.
 */
export function PartnerScope({ tenantCode, children }: { readonly tenantCode: string; readonly children: ReactNode }) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let live = true;
    let close: (() => void) | null = null;
    void portalOrigin().then((origin) => {
      if (!live) return;
      close = pushCustomerApiBridge(tenantCode, origin);
      setReady(true);
    });
    return () => {
      live = false;
      close?.();
      setReady(false);
    };
  }, [tenantCode]);
  return ready ? <CxThemeScope theme={null}>{children}</CxThemeScope> : null;
}

/** Tên của hội thoại phía khách: tên gợi nhớ, nhóm theo tên nhóm, kênh chính theo tên doanh nghiệp. */
export function partnerConversationTitle(conversation: ConnectConversationView, tenantName: string): string {
  const real = conversation.isMainChannel ? tenantName : (conversation.title ?? tenantName);
  return shownTitle(conversation, real);
}

function errorText(cause: unknown, fallback: string): string {
  return cause instanceof Error && cause.message ? cause.message : fallback;
}

/** Khung chat của mục `p~<mã-dn>~<id>` trong tab Khách hàng: giao diện PHÍA KHÁCH (nhóm, mời đồng nghiệp, tạo nhóm như cổng khách). */
export function PartnerChatThread({ itemId, onBack, onChanged, onOpen }: {
  readonly itemId: string;
  readonly onBack: () => void;
  readonly onChanged: () => void;
  readonly onOpen?: (itemId: string) => void;
}) {
  const parsed = parsePartnerItemId(itemId);
  if (!parsed) return <p className={ui.err} role="alert" style={{ padding: 16 }}>Không mở được hội thoại.</p>;
  return (
    <PartnerScope tenantCode={parsed.tenantCode}>
      <PartnerThreadBody tenantCode={parsed.tenantCode} conversationId={parsed.conversationId} onBack={onBack} onChanged={onChanged} onOpen={onOpen} />
    </PartnerScope>
  );
}

function PartnerThreadBody({ tenantCode, conversationId, onBack, onChanged, onOpen }: {
  readonly tenantCode: string;
  readonly conversationId: string;
  readonly onBack: () => void;
  readonly onChanged: () => void;
  readonly onOpen?: (itemId: string) => void;
}) {
  const backend = useMemo(() => createBackend('customer', partnerFetcher(tenantCode), `partner:${tenantCode}`), [tenantCode]);
  const [tenant, setTenant] = useState<PartnerTenant>();
  const [list, setList] = useState<readonly ConnectConversationView[]>([]);
  const [conversation, setConversation] = useState<ConnectConversationView>();
  const [error, setError] = useState<string>();
  const [sheet, setSheet] = useState<'group' | 'invite' | null>(null);
  // Họp online phía khách (danh sách / phòng họp) mở đè lên khung chat, không rời trang ERP.
  const [meeting, setMeeting] = useState<{ readonly view: 'list' } | { readonly view: 'room'; readonly id: string } | null>(null);
  const [epoch, setEpoch] = useState(0);
  const startCall = usePartnerCallStarter(tenantCode);
  const load = useCallback(async () => {
    try {
      const [tenants, page] = await Promise.all([partnerApi.tenants(), backend.conversations()]);
      const mine = tenants.tenants.find((t) => t.tenantCode === tenantCode) ?? (await partnerApi.tenants(true)).tenants.find((t) => t.tenantCode === tenantCode);
      if (!mine) throw new ConnectApiError('Không tìm thấy hội thoại.', 404);
      const found = page.items.find((c) => c.id === conversationId) ?? (await partnerApi.conversation(tenantCode, conversationId));
      setTenant(mine);
      setList(page.items);
      setConversation(found);
      setError(undefined);
    } catch (cause) {
      setError(errorText(cause, 'Không mở được hội thoại.'));
    }
  }, [backend, conversationId, tenantCode]);
  useEffect(() => {
    void load();
  }, [load]);
  const changed = useCallback(() => {
    onChanged();
    void load();
  }, [load, onChanged]);

  if (error && !conversation) return <p className={ui.err} role="alert" style={{ padding: 16 }}>{error}</p>;
  if (!conversation || !tenant) return <p className={ui.muted} style={{ padding: 16 }}>Đang tải…</p>;
  const meName = conversation.people.find((p) => p.id === tenant.customerId)?.displayName ?? 'Bạn';
  const extraMenuItems = [
    { id: 'partner-new-group', label: 'Tạo nhóm', icon: <Users size={16} />, onSelect: () => setSheet('group') },
    { id: 'partner-invite', label: 'Mời đồng nghiệp', icon: <UserPlus size={16} />, onSelect: () => setSheet('invite') },
  ];
  return (
    // Lưới một ô: khung chat (ChatThreadArea) chiếm hết chiều cao như ở chat nội bộ, ô soạn nằm sát đáy; hộp thoại/ngăn trượt là lớp phủ cố định nên không chiếm ô.
    <div style={{ display: 'grid', gridTemplate: 'minmax(0, 1fr) / minmax(0, 1fr)', minWidth: 0, minHeight: 0, height: '100%' }} data-partner-thread={`${tenantCode}:${conversationId}`}>
      <ConnectThread
        key={`${conversation.id}:${epoch}`}
        backend={backend}
        conversation={conversation}
        meId={tenant.customerId}
        tenantName={tenant.tenantName}
        forwardTargets={list.filter((c) => c.id !== conversation.id)}
        onBack={onBack}
        onChanged={changed}
        onSent={(preview) => bumpCustomerListItem(partnerItemId(tenantCode, conversation.id), preview)}
        onLeft={() => {
          onChanged();
          onBack();
        }}
        extraMenuItems={extraMenuItems}
        onCall={startCall ? (mode) => startCall(conversation.id, mode === 'video' ? 'video' : 'audio') : undefined}
        onMeetings={() => setMeeting({ view: 'list' })}
        onOpenMeeting={(id) => setMeeting({ view: 'room', id })}
      />
      {meeting && typeof document !== 'undefined' ? createPortal(
        <div style={{ position: 'fixed', inset: 0, zIndex: 1200, overflow: 'auto' }} data-partner-meeting={meeting.view}>
          {meeting.view === 'room' ? (
            <CustomerMeetingRoom key={meeting.id} meetingId={meeting.id} onLeave={() => setMeeting(null)} />
          ) : (
            <CustomerMeetingsPage tenantCode={tenantCode} conversationId={conversation.id} onBack={() => setMeeting(null)} onOpenRoom={(m) => setMeeting({ view: 'room', id: m.id })} />
          )}
        </div>,
        document.body,
      ) : null}
      {sheet === 'group' ? (
        <NewCustomerGroupSheet
          meName={meName}
          onClose={() => setSheet(null)}
          onCreated={(created) => {
            onChanged();
            setEpoch((value) => value + 1);
            if (onOpen) onOpen(`p~${tenantCode}~${created.id}`);
            else window.location.hash = partnerChatHash(tenantCode, created.id);
          }}
          onInviteMore={() => setSheet('invite')}
        />
      ) : null}
      {sheet === 'invite' ? <InviteColleaguesSheet onClose={() => setSheet(null)} /> : null}
    </div>
  );
}

/** Mở hội thoại vừa vào (hoặc tab Khách hàng nếu đang chờ duyệt) trong khung Tin nhắn của trang. */
export function partnerJoinTarget(result: PartnerJoinResponse): string {
  const id = result.conversationId ?? result.directConversationId;
  return id ? partnerChatHash(result.tenantCode, id) : '#chat/khach';
}

const pendingText = (result: PartnerJoinResponse): string | null =>
  !result.pending ? null : result.pendingKind === 'group' ? `Đã gửi yêu cầu vào nhóm của ${result.tenantName}. Chờ duyệt.` : `Đang chờ ${result.tenantName} duyệt.`;

/** "Nhập link mời" ở tab Khách hàng: dán link/QR của doanh nghiệp khác hoặc gõ mã mời → vào ngay bằng tài khoản ERP. */
export function PartnerJoinDialog({ onClose, onJoined }: { readonly onClose: () => void; readonly onJoined: (result: PartnerJoinResponse) => void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<PartnerJoinResponse>();
  const submit = async () => {
    const parsed = parseConnectInviteInput(text);
    if (!parsed) {
      setError('Link hoặc mã mời không đúng.');
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      const result = await partnerApi.join('code' in parsed ? { invitationCode: parsed.code, via: 'code' } : { tenantCode: parsed.tenantCode, invitationCode: parsed.invitationCode, via: parsed.via });
      if (result.pending && !result.conversationId) setDone(result);
      onJoined(result);
      if (!result.pending || result.conversationId) onClose();
    } catch (cause) {
      setError(errorText(cause, 'Không vào được. Vui lòng thử lại.'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog label="Nhập link mời" onClose={onClose}>
      {done ? (
        <p className={ui.cardMsg} role="status">{pendingText(done)}</p>
      ) : (
        <form className={ui.stack} onSubmit={(event) => { event.preventDefault(); void submit(); }}>
          <input className={ui.input} value={text} onChange={(event) => setText(event.target.value)} placeholder="Dán link hoặc mã mời" aria-label="Link hoặc mã mời" autoFocus autoCapitalize="none" autoCorrect="off" maxLength={500} />
          {error ? <p className={ui.err} role="alert">{error}</p> : null}
          <div className={ui.actions}>
            <button type="button" className={ui.btn} onClick={onClose}>Huỷ</button>
            <button type="submit" className={`${ui.btn} ${ui.primary}`} disabled={busy || !text.trim()}>{busy ? 'Đang vào…' : 'Vào'}</button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

const ACCEPT_KEY = 'connect.partner.accept';

/** Lời mời đang nhận: phần `#` của trang, hoặc bản đã nhớ trước khi chuyển sang trang đăng nhập (phần `#` không đi qua đăng nhập). Chỉ nhớ 30 phút. */
export function readPendingAccept(hash: string, storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null): ParsedConnectInvite | null {
  const fromHash = parsePartnerAcceptHash(hash);
  if (fromHash) {
    try {
      storage?.setItem(ACCEPT_KEY, JSON.stringify({ hash, at: Date.now() }));
    } catch {
      /* trình duyệt chặn lưu trữ */
    }
    return fromHash;
  }
  try {
    const saved = JSON.parse(storage?.getItem(ACCEPT_KEY) ?? 'null') as { hash?: string; at?: number } | null;
    if (saved?.hash && typeof saved.at === 'number' && Date.now() - saved.at < 30 * 60_000) return parsePartnerAcceptHash(saved.hash);
  } catch {
    /* hỏng: bỏ qua */
  }
  return null;
}

function sessionStore(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

/**
 * Trang ERP `/connect/nhan-loi-moi#<mã-dn>/<moi|chung|nhom>/<mã>[/qr]` (nút "Vào bằng tài khoản ERP" ở trang mời của cổng khách): chưa đăng nhập thì sang trang đăng
 * nhập rồi quay lại; "Tham gia <doanh nghiệp>?" → vào ngay và mở hội thoại trong khung Tin nhắn của ERP.
 */
export function PartnerAcceptPage({ loginPath = '/login', homePath = '/dashboard', navigate }: { readonly loginPath?: string; readonly homePath?: string; readonly navigate?: (url: string) => void }) {
  const go = useCallback((url: string) => (navigate ? navigate(url) : window.location.assign(url)), [navigate]);
  const [invite, setInvite] = useState<ParsedConnectInvite | null | undefined>();
  const [preview, setPreview] = useState<PartnerInvitePreview>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  useEffect(() => {
    const parsed = readPendingAccept(window.location.hash, sessionStore());
    setInvite(parsed);
    if (!parsed) return;
    partnerApi
      .preview(parsed.tenantCode, parsed.invitationCode)
      .then(setPreview)
      .catch((cause: unknown) => {
        if (cause instanceof ConnectApiError && cause.status === 401) {
          go(`${loginPath}?next=${encodeURIComponent(CONNECT_PARTNER_ACCEPT_PATH)}`);
          return;
        }
        setError(errorText(cause, 'Không mở được lời mời.'));
      });
  }, [go, loginPath]);
  const accept = async () => {
    if (!invite || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const result = await partnerApi.join({ tenantCode: invite.tenantCode, invitationCode: invite.invitationCode, via: invite.via });
      sessionStore()?.removeItem(ACCEPT_KEY);
      if (result.pending && !result.conversationId) {
        setPending(pendingText(result));
        setBusy(false);
        return;
      }
      go(`${homePath}${partnerJoinTarget(result)}`);
    } catch (cause) {
      setError(errorText(cause, 'Không vào được. Vui lòng thử lại.'));
      setBusy(false);
    }
  };
  const name = preview?.tenantName ?? '';
  return (
    <div className={ui.root}>
      <div className={ui.landing}>
        <div className={ui.brand}>
          <span className={ui.logo}>{brandInitials(name || 'SV')}</span>
          <h1>{invite === null ? 'Link mời không hợp lệ' : name ? `Tham gia ${name}` : 'Đang mở lời mời…'}</h1>
          {preview ? <span className={ui.brandSub}>Bằng tài khoản ERP: {preview.displayName}</span> : null}
          {preview?.invitation && !preview.member ? <span className={ui.brandSub}>{partnerInviteLine(preview.invitation)}</span> : null}
        </div>
        {preview && !preview.invitation && !preview.member ? <p className={ui.cardMsg} role="alert">Link đã hết hạn hoặc đã dùng.</p> : null}
        {pending ? <p className={ui.cardMsg} role="status">{pending}</p> : null}
        {error ? <p className={ui.err} role="alert">{error}</p> : null}
        <div className={ui.grow} />
        <div className={ui.stack}>
          {preview && !pending && (preview.invitation || preview.member) ? (
            <button type="button" className={`${ui.btn} ${ui.primary} ${ui.lg}`} disabled={busy} onClick={() => void accept()}>{busy ? 'Đang vào…' : preview.member ? 'Mở chat' : 'Tham gia'}</button>
          ) : null}
          <button type="button" className={`${ui.btn} ${ui.lg}`} onClick={() => go(homePath)}>Về trang chủ</button>
        </div>
      </div>
    </div>
  );
}

/** Dòng "ai mời / vào nhóm nào" ở trang nhận lời mời bằng tài khoản ERP. */
export function partnerInviteLine(invitation: { kind: string; label?: string | null; inviterName?: string | null }): string {
  const who = invitation.inviterName?.trim();
  if (invitation.kind === 'group') {
    const group = invitation.label?.trim();
    if (group) return who ? `${who} mời vào nhóm ${group}` : `Vào nhóm ${group}`;
  }
  return who ? `${who} mời bạn trò chuyện` : 'Lời mời trò chuyện';
}
