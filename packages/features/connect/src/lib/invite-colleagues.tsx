'use client';

import {
  CONNECT_PORTAL_PERMISSION_LABELS,
  CONNECT_PORTAL_PERMISSIONS,
  normalizePortalPermissions,
  type ColleagueInviteOptions,
  type ColleagueRequestView,
  type ConnectPortalPermission,
  type CreateColleagueInviteResponse,
} from '@enterprise-platform/contracts-connect';
import { SearchableSelect } from '@enterprise-platform/shared-ui';
import { Link2, Share2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { copyText, useQr } from './ui-parts';
import { customerW3Api, portalUrl, shareInvite, shortName } from './w3-api';
import { dayMonth, errorText, W3Avatar, W3Check, W3Sheet } from './w3-parts';
import w3 from './w3.module.css';

const VIA_LABEL: Record<string, string> = { qr: 'Qua QR', link: 'Qua link', code: 'Qua mã mời' };

/**
 * Màn 5 "Mời đồng nghiệp" (KHÁCH): QR + link mời người cùng công ty vào kênh, sao chép, chia sẻ (Zalo / Email), quyền người được mời (chỉ cấp được quyền mình có),
 * hạn (24 giờ mặc định), "Duyệt trước khi vào", và danh sách người xin vào chờ duyệt. Mỗi lần đổi tuỳ chọn bấm "Tạo mã mới" (mã cũ bị thu hồi).
 */
export function InviteColleaguesSheet({ onClose }: { readonly onClose: () => void }) {
  const [options, setOptions] = useState<ColleagueInviteOptions>();
  const [permissions, setPermissions] = useState<ConnectPortalPermission[]>(['chat']);
  const [hours, setHours] = useState(24);
  const [approval, setApproval] = useState(true);
  const [invite, setInvite] = useState<CreateColleagueInviteResponse>();
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [requests, setRequests] = useState<ColleagueRequestView[]>([]);
  const [message, setMessage] = useState<{ text: string; error: boolean }>();
  const url = invite ? portalUrl(invite.path, null) : '';
  const qr = useQr(invite ? portalUrl(invite.path, null, 'qr') : undefined, 360);

  const loadRequests = useCallback(() => {
    customerW3Api.colleagueRequests().then((list) => setRequests(list.filter((r) => r.status === 'pending'))).catch(() => undefined);
  }, []);

  const create = useCallback(async (input: { permissions: ConnectPortalPermission[]; hours: number; approval: boolean }, previous?: string) => {
    setBusy(true);
    try {
      if (previous) await customerW3Api.revokeColleagueInvite(previous).catch(() => undefined);
      setInvite(await customerW3Api.createColleagueInvite({ permissions: input.permissions, expiresInHours: input.hours, requireApproval: input.approval }));
      setDirty(false);
      setMessage(undefined);
    } catch (cause) {
      setMessage({ text: errorText(cause, 'Không tạo được link mời.'), error: true });
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    let live = true;
    customerW3Api
      .colleagueOptions()
      .then((value) => {
        if (!live) return;
        setOptions(value);
        setHours(value.defaultHours);
        setApproval(value.approvalDefault);
        if (value.allowed) void create({ permissions: ['chat'], hours: value.defaultHours, approval: value.approvalDefault });
      })
      .catch((cause: unknown) => live && setMessage({ text: errorText(cause, 'Không mở được màn mời.'), error: true }));
    loadRequests();
    return () => {
      live = false;
    };
  }, [create, loadRequests]);

  const toggle = (permission: ConnectPortalPermission, on: boolean) => {
    setPermissions((current) => normalizePortalPermissions(on ? [...current, permission] : current.filter((p) => p !== permission && !(permission === 'orders.view' && p === 'documents.approve'))));
    setDirty(true);
  };
  const decide = (request: ColleagueRequestView, approve: boolean) =>
    void customerW3Api
      .decideColleague(request.id, approve)
      .then(() => {
        setMessage({ text: approve ? `Đã duyệt ${request.displayName}.` : `Đã từ chối ${request.displayName}.`, error: false });
        loadRequests();
      })
      .catch((cause: unknown) => setMessage({ text: errorText(cause, 'Không xử lý được yêu cầu.'), error: true }));

  const company = options?.companyName;
  return (
    <W3Sheet side="customer" label="Mời đồng nghiệp" title="Mời đồng nghiệp" onClose={onClose}>
      {!options && !message ? <p className={`${w3.mut} ${w3.center}`}>Đang tải…</p> : null}
      {options && !options.allowed ? <p className={w3.notice} role="status">{options.reason}</p> : null}
      {options?.allowed ? (
        <div className={w3.center} style={{ display: 'grid', gap: 6 }}>
          <p style={{ margin: 0 }}>Mời người của <b>{company ?? 'công ty bạn'}</b> vào kênh</p>
          {qr ? <img className={w3.qr} src={qr} alt="QR mời đồng nghiệp" width={166} height={166} /> : <span className={w3.qrEmpty} aria-hidden="true" />}
          <div className={w3.link}>{url ? url.replace(/^https?:\/\//, '') : 'Đang tạo link…'}</div>
          {invite?.invite.shortCode ? <div className={w3.mut}>Mã mời: <b>{invite.invite.shortCode}</b></div> : null}
          <button type="button" className={w3.btn} disabled={!url || busy} onClick={() => void copyText(url).then((ok) => setMessage({ text: ok ? 'Đã sao chép link mời.' : 'Không sao chép được.', error: !ok }))}><Link2 size={15} aria-hidden="true" style={{ verticalAlign: 'middle' }} /> Sao chép link</button>
          <button type="button" className={`${w3.btn} ${w3.btnO}`} disabled={!url || busy} onClick={() => void shareInvite({ title: `Mời vào kênh ${options.tenantName}`, text: invite?.shareText ?? '', url })}><Share2 size={15} aria-hidden="true" style={{ verticalAlign: 'middle' }} /> Chia sẻ Zalo / Email</button>
          <div className={w3.options} style={{ marginTop: 8 }}>
            <span>Quyền người được mời:</span>
            {CONNECT_PORTAL_PERMISSIONS.map((permission) => {
              const mine = options.myPermissions.includes(permission);
              return (
                <W3Check key={permission} checked={permissions.includes(permission)} disabled={permission === 'chat' || !mine} onChange={permission === 'chat' ? undefined : (on) => toggle(permission, on)}>
                  {CONNECT_PORTAL_PERMISSION_LABELS[permission]}{!mine ? <span className={w3.mut}> (bạn chưa có quyền này)</span> : null}
                </W3Check>
              );
            })}
            <span>
              Hết hạn:{' '}
              <SearchableSelect
                style={{ display: 'inline-flex', width: 140, verticalAlign: 'middle' }}
                height={28}
                dropdownMinWidth={140}
                searchInDropdown
                hideDropdownSearch
                clearable={false}
                options={options.expiryOptions.map((o) => ({ value: String(o.hours), label: o.label }))}
                value={String(hours)}
                onChange={(v) => { setHours(Number(v)); setDirty(true); }}
              />
              {' · '}Duyệt trước khi vào:{' '}
              {options.approvalRequired ? <b>Bật</b> : (
                <button type="button" className={w3.textBtn} aria-pressed={approval} onClick={() => { setApproval((v) => !v); setDirty(true); }}>{approval ? 'Bật' : 'Tắt'}</button>
              )}
            </span>
            {dirty ? <button type="button" className={`${w3.btn} ${w3.btnSm}`} disabled={busy} onClick={() => void create({ permissions, hours, approval }, invite?.invite.id)}>{busy ? 'Đang tạo…' : 'Tạo mã mới với tuỳ chọn này'}</button> : null}
            {invite ? <span className={w3.mut}>Link dùng được {invite.invite.maxUses ?? 'nhiều'} lần · đến {new Date(invite.invite.expiresAt).toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</span> : null}
          </div>
        </div>
      ) : null}
      {message ? <p className={message.error ? w3.err : w3.ok} role={message.error ? 'alert' : 'status'}>{message.text}</p> : null}
      {requests.length > 0 ? (
        <div className={w3.list} aria-label="Chờ duyệt">
          <b className={w3.section}>Chờ duyệt ({requests.length})</b>
          {requests.map((r) => (
            <div key={r.id} className={`${w3.row} ${w3.rowPending}`}>
              <W3Avatar seed={r.accountId} name={r.displayName} />
              <div className={w3.rowMain}>
                Chờ duyệt: {r.displayName}<br />
                <span className={w3.mut}>{VIA_LABEL[r.via] ?? 'Qua link'} · {dayMonth(r.createdAt)} · Mời bởi {shortName(r.invitedBy.name)}</span><br />
                <span className={w3.inline}>
                  <button type="button" className={w3.textBtn} onClick={() => decide(r, true)}>[Duyệt]</button>
                  <button type="button" className={w3.textBtn} onClick={() => decide(r, false)}>[Từ chối]</button>
                </span>
              </div>
            </div>
          ))}
        </div>
      ) : null}
    </W3Sheet>
  );
}
