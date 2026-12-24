'use client';

import type { ConnectFriendInviteLink, ConnectPersonalFriendsResponse } from '@enterprise-platform/contracts-connect';
import { Link2, Phone, QrCode, Search, Share2 } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { copyText, useQr } from '../ui-parts';
import { portalUrl, shareInvite } from '../w3-api';
import { personalApi } from './personal-api';
import { PersonalAvatar, PersonalGate, PersonalTop, personalErrorText, usePersonalPoll, usePersonalSession } from './personal-parts';
import p from './personal.module.css';

/**
 * "Thêm bạn bè" (sơ đồ Cá nhân; mẫu màn 20 bản bạn bè): bằng số điện thoại (máy chủ tôn trọng "cho tìm bằng số" và "nhận lời mời kết bạn" của người kia), hoặc
 * QR/link kết bạn (người mở bấm "Kết bạn" là thành bạn ngay, ghi vết "Mời bởi").
 */
export function AddFriendSheet({ meName, onClose, onChanged }: { readonly meName: string; readonly onClose: () => void; readonly onChanged?: () => void }) {
  const [tab, setTab] = useState<'phone' | 'qr'>('phone');
  const [phone, setPhone] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error: boolean }>();
  const [link, setLink] = useState<ConnectFriendInviteLink>();
  const url = link ? portalUrl(link.path, null) : '';
  const qr = useQr(link ? portalUrl(link.path, null, 'qr') : undefined, 360);

  const send = (event: FormEvent) => {
    event.preventDefault();
    if (!phone.trim()) return;
    setBusy(true);
    setNotice(undefined);
    personalApi
      .addByPhone(phone.trim(), message.trim() || undefined)
      .then((result) => {
        setNotice({ text: result.status === 'accepted' ? `Hai bạn đã là bạn bè${result.friend ? ` (${result.friend.displayName})` : ''}.` : result.status === 'already_friends' ? 'Hai bạn đã là bạn bè.' : 'Đã gửi lời mời kết bạn.', error: false });
        setPhone('');
        onChanged?.();
      })
      .catch((cause: unknown) => setNotice({ text: personalErrorText(cause, 'Không gửi được lời mời.'), error: true }))
      .finally(() => setBusy(false));
  };

  const makeLink = useCallback(() => {
    setBusy(true);
    personalApi.friendLink().then(setLink).catch((cause: unknown) => setNotice({ text: personalErrorText(cause, 'Không tạo được link.'), error: true })).finally(() => setBusy(false));
  }, []);
  useEffect(() => {
    if (tab === 'qr' && !link) makeLink();
  }, [tab, link, makeLink]);

  return (
    <div className={p.root} role="dialog" aria-label="Thêm bạn bè">
      <PersonalTop title="Thêm bạn bè" onBack={onClose} />
      <div className={p.body}>
        <div className={p.seg} role="tablist">
          <button type="button" role="tab" aria-selected={tab === 'phone'} className={tab === 'phone' ? p.segOn : ''} onClick={() => setTab('phone')}><Phone size={14} aria-hidden="true" style={{ verticalAlign: 'middle' }} /> Số điện thoại</button>
          <button type="button" role="tab" aria-selected={tab === 'qr'} className={tab === 'qr' ? p.segOn : ''} onClick={() => setTab('qr')}><QrCode size={14} aria-hidden="true" style={{ verticalAlign: 'middle' }} /> QR / link</button>
        </div>
        {tab === 'phone' ? (
          <form onSubmit={send} noValidate>
            <label className={p.label} htmlFor="p-friend-phone">Số điện thoại của bạn bè</label>
            <input id="p-friend-phone" className={p.input} inputMode="tel" autoComplete="off" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="VD. 0901 234 567" />
            <label className={p.label} htmlFor="p-friend-msg">Lời nhắn (tuỳ chọn)</label>
            <input id="p-friend-msg" className={p.input} maxLength={200} value={message} onChange={(e) => setMessage(e.target.value)} placeholder={`Mình là ${meName}`} />
            <button type="submit" className={p.btn} disabled={busy || !phone.trim()}>Gửi lời mời kết bạn</button>
            <p className={p.mut}>Chỉ tìm được người cho phép “tìm bằng số điện thoại” và nhận lời mời kết bạn (Cài đặt › Quyền riêng tư).</p>
          </form>
        ) : (
          <div className={p.center}>
            {qr ? <img className={p.qr} src={qr} alt="QR kết bạn" width={150} height={150} /> : <span className={p.qr} aria-hidden="true" />}
            {link ? <div className={p.mut}>{link.shortCode ? `Mã: ${link.shortCode}` : url}</div> : null}
            <button type="button" className={p.btn} disabled={!link} onClick={() => void copyText(url).then((ok) => setNotice({ text: ok ? 'Đã sao chép link.' : url, error: false }))}><Link2 size={15} aria-hidden="true" style={{ verticalAlign: 'middle' }} /> Sao chép link</button>
            <button type="button" className={`${p.btn} ${p.btnO}`} disabled={!link} onClick={() => link && void shareInvite({ title: 'Kết bạn trên SVN Connect', text: link.shareText, url })}><Share2 size={15} aria-hidden="true" style={{ verticalAlign: 'middle' }} /> Chia sẻ Zalo / Messenger / SMS</button>
            <div className={p.card} style={{ textAlign: 'left', fontSize: 12 }}>
              <b><Search size={15} aria-hidden="true" style={{ verticalAlign: 'middle' }} /> Truy vết người mời</b>
              <br />Mã này do <b>{meName}</b> tạo.
              <br />Người mở link sẽ thành bạn của bạn và ghi nhận “Mời bởi {meName.split(/\s+/).pop()}”.
            </div>
            {link ? <p className={p.mut}>Hết hạn: {new Date(link.expiresAt).toLocaleDateString('vi-VN')} · Số lượt: {link.maxUses ?? 'không giới hạn'}</p> : null}
            <button type="button" className={p.link} disabled={busy} onClick={makeLink}>Tạo mã mới</button>
          </div>
        )}
        {notice ? <p className={notice.error ? p.err : p.ok} role={notice.error ? 'alert' : 'status'}>{notice.text}</p> : null}
      </div>
    </div>
  );
}

/**
 * Danh bạ › Bạn bè (khe `friendsSection` của cổng khách, phần W1): lời mời đang chờ [Đồng ý] [Từ chối], bạn bè (bấm để nhắn, ⋯ Huỷ kết bạn / Chặn), đã chặn (Bỏ chặn),
 * "＋ Thêm bạn". Tự lấy phiên vùng cá nhân bằng phiên tài khoản; KHÔNG đổi thẻ của lõi chat (Danh bạ còn mục Đồng nghiệp của doanh nghiệp đang mở).
 */
export function FriendsSection({ onOpenChat }: { readonly onOpenChat?: (conversationId: string) => void }) {
  const state = usePersonalSession(false);
  const [data, setData] = useState<ConnectPersonalFriendsResponse>();
  const [error, setError] = useState<string>();
  const [adding, setAdding] = useState(false);
  const [menu, setMenu] = useState<string | null>(null);
  const reload = useCallback(() => {
    personalApi.friends().then((value) => { setData(value); setError(undefined); }).catch((cause: unknown) => setError(personalErrorText(cause, 'Không tải được bạn bè.')));
  }, []);
  useEffect(() => {
    if (state.kind === 'ready') reload();
  }, [state.kind, reload]);
  usePersonalPoll(() => state.kind === 'ready' && reload(), 30_000);
  const act = (work: Promise<unknown>) => void work.then(reload).catch((cause: unknown) => setError(personalErrorText(cause, 'Không thực hiện được.')));
  const meName = state.kind === 'ready' ? state.session.profile.displayName : 'Bạn';

  if (adding) return <AddFriendSheet meName={meName} onClose={() => setAdding(false)} onChanged={reload} />;
  return (
    <section className={p.root} aria-label="Bạn bè" style={{ flex: 'none' }}>
      <PersonalGate state={state}>
        <div className={p.body}>
          <div className={p.postHead}>
            <b style={{ flex: 1 }}>Bạn bè{data ? ` (${data.friends.length})` : ''}</b>
            <button type="button" className={`${p.btn} ${p.btnSm}`} onClick={() => setAdding(true)}>＋ Thêm bạn</button>
          </div>
          {error ? <p className={p.err} role="alert">{error}</p> : null}
          {data && data.incoming.length > 0 ? <p className={p.section}>Lời mời kết bạn ({data.incoming.length})</p> : null}
          {data?.incoming.map((request) => (
            <div key={request.id} className={`${p.row} ${p.warn}`}>
              <PersonalAvatar name={request.person.displayName} url={request.person.avatarUrl} seed={request.person.id} />
              <span className={p.rowText}>
                <span><b>{request.person.displayName}</b></span>
                <span className={p.mut}>{request.message ?? (request.via === 'phone' ? 'Tìm bạn bằng số điện thoại' : 'Qua link kết bạn')}</span>
              </span>
              <button type="button" className={`${p.btn} ${p.btnSm}`} onClick={() => act(personalApi.respond(request.id, true))}>Đồng ý</button>
              <button type="button" className={`${p.btn} ${p.btnO} ${p.btnSm}`} onClick={() => act(personalApi.respond(request.id, false))}>Từ chối</button>
            </div>
          ))}
          {data?.friends.map((friend) => (
            <div key={friend.id} className={p.row}>
              <PersonalAvatar name={friend.displayName} url={friend.avatarUrl} seed={friend.id} />
              <button type="button" className={`${p.rowText} ${p.link}`} style={{ color: 'inherit', textAlign: 'left' }} onClick={() => friend.conversationId && onOpenChat?.(friend.conversationId)}>
                <span><b>{friend.displayName}</b></span>
              </button>
              <button type="button" className={p.link} aria-label={`Tuỳ chọn cho ${friend.displayName}`} aria-expanded={menu === friend.id} onClick={() => setMenu(menu === friend.id ? null : friend.id)}>⋯</button>
              {menu === friend.id ? (
                <span role="menu" style={{ display: 'flex', gap: 8 }}>
                  <button type="button" role="menuitem" className={p.link} onClick={() => { setMenu(null); act(personalApi.unfriend(friend.id)); }}>Huỷ kết bạn</button>
                  <button type="button" role="menuitem" className={p.link} style={{ color: '#dc2626' }} onClick={() => { setMenu(null); act(personalApi.block(friend.id)); }}>Chặn</button>
                </span>
              ) : null}
            </div>
          ))}
          {data && data.friends.length === 0 && data.incoming.length === 0 ? <p className={p.mut}>Chưa có bạn bè. Thêm bạn bằng số điện thoại hoặc gửi QR / link kết bạn.</p> : null}
          {data && data.outgoing.length > 0 ? <p className={p.section}>Đã gửi lời mời ({data.outgoing.length})</p> : null}
          {data?.outgoing.map((request) => (
            <div key={request.id} className={p.row}>
              <PersonalAvatar name={request.person.displayName} url={request.person.avatarUrl} seed={request.person.id} />
              <span className={p.rowText}><span>{request.person.displayName}</span><span className={p.mut}>Chờ đồng ý</span></span>
              <button type="button" className={p.link} onClick={() => act(personalApi.cancelRequest(request.id))}>Thu hồi</button>
            </div>
          ))}
          {data && data.blocked.length > 0 ? <p className={p.section}>Đã chặn</p> : null}
          {data?.blocked.map((person) => (
            <div key={person.id} className={p.row}>
              <PersonalAvatar name={person.displayName} url={person.avatarUrl} seed={person.id} />
              <span className={p.rowText}><span>{person.displayName}</span></span>
              <button type="button" className={p.link} onClick={() => act(personalApi.unblock(person.id))}>Bỏ chặn</button>
            </div>
          ))}
        </div>
      </PersonalGate>
    </section>
  );
}
