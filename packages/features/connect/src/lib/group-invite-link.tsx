'use client';

import { CONNECT_INVITE_EXPIRY_OPTIONS, CONNECT_INVITE_USES_OPTIONS, type ConnectGroupMeta, type CreateGroupInviteLinkResponse, type GroupInviteLinkView } from '@enterprise-platform/contracts-connect';
import { SearchableSelect } from '@enterprise-platform/shared-ui';
import { Link2, Search, Share2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { copyText, useQr } from './ui-parts';
import { groupW3Api, portalUrl, shareInvite, shortName, type ConnectSide } from './w3-api';
import { dayMonth, errorText, W3Check, W3Sheet } from './w3-parts';
import w3 from './w3.module.css';

const expiryLabel = (hours: number) => CONNECT_INVITE_EXPIRY_OPTIONS.find((o) => o.hours === hours)?.label ?? `${Math.round(hours / 24)} ngày`;

/**
 * Màn 20 "Mời vào nhóm" (hai phía): QR + link có TRUY VẾT ("Mã này do X tạo, mọi người vào bằng mã này ghi nhận Mời bởi X"), sao chép, chia sẻ (Zalo / Messenger / SMS),
 * hạn (7 ngày ▾), số lượt (50 ▾), "Admin duyệt trước khi vào", thu hồi / tạo mã mới bất kỳ lúc nào. Mã đầy đủ chỉ hiện ngay lúc tạo (máy chủ chỉ giữ băm), nên mở lại màn này thì tạo mã mới.
 */
export function GroupInviteLinkSheet({ side, conversationId, groupTitle, portalOrigin, meName, onClose }: {
  readonly side: ConnectSide;
  readonly conversationId: string;
  readonly groupTitle: string;
  /** Nhân viên: `capabilities.portalOrigin` (link phải mở trên cổng khách). Khách: bỏ trống (dùng origin của trang). */
  readonly portalOrigin?: string | null;
  readonly meName: string;
  readonly onClose: () => void;
}) {
  const api = useMemo(() => groupW3Api(side), [side]);
  const [meta, setMeta] = useState<ConnectGroupMeta>();
  const [links, setLinks] = useState<GroupInviteLinkView[]>([]);
  const [created, setCreated] = useState<CreateGroupInviteLinkResponse>();
  const [hours, setHours] = useState(168);
  const [uses, setUses] = useState(50);
  const [approval, setApproval] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean }>();
  const url = created ? portalUrl(created.path, portalOrigin) : '';
  const qr = useQr(created ? portalUrl(created.path, portalOrigin, 'qr') : undefined, 360);

  const loadLinks = useCallback(() => {
    api.links(conversationId).then(setLinks).catch(() => undefined);
  }, [api, conversationId]);
  const create = useCallback(async (input: { hours: number; uses: number; approval: boolean }) => {
    setBusy(true);
    try {
      setCreated(await api.createLink(conversationId, { expiresInHours: input.hours, maxUses: input.uses, requireApproval: input.approval, replaceMine: true }));
      setMessage(undefined);
      loadLinks();
    } catch (cause) {
      setMessage({ text: errorText(cause, 'Không tạo được mã mời.'), error: true });
    } finally {
      setBusy(false);
    }
  }, [api, conversationId, loadLinks]);

  useEffect(() => {
    let live = true;
    api
      .meta(conversationId)
      .then((value) => {
        if (!live) return;
        setMeta(value);
        // Thành viên thường luôn phải được duyệt; mặc định bật cho mọi người.
        if (value.canInvite) void create({ hours: 168, uses: 50, approval: true });
      })
      .catch((cause: unknown) => live && setMessage({ text: errorText(cause, 'Không mở được màn mời.'), error: true }));
    return () => {
      live = false;
    };
  }, [api, conversationId, create]);

  const others = links.filter((l) => l.state === 'active' && l.id !== created?.link.id);
  const by = created?.link.createdBy.name ?? meName;
  return (
    <W3Sheet side={side} label={`Mời vào nhóm ${groupTitle}`} title={`Mời vào “${groupTitle}”`} onClose={onClose}>
      {meta && !meta.canInvite ? <p className={w3.notice} role="status">{meta.archivedAt ? 'Nhóm đã lưu trữ.' : 'Chỉ trưởng nhóm hoặc phó nhóm được tạo mã mời.'}</p> : null}
      {meta?.canInvite ? (
        <div className={w3.center} style={{ display: 'grid', gap: 6 }}>
          {qr ? <img className={w3.qr} src={qr} alt={`QR mời vào nhóm ${groupTitle}`} width={166} height={166} /> : <span className={w3.qrEmpty} aria-hidden="true" />}
          <div className={w3.link}>{url ? url.replace(/^https?:\/\//, '') : 'Đang tạo mã…'}</div>
          {created?.link.shortCode ? <div className={w3.mut}>Mã: <b>{created.link.shortCode}</b></div> : null}
          <button type="button" className={w3.btn} disabled={!url || busy} onClick={() => void copyText(url).then((ok) => setMessage({ text: ok ? 'Đã sao chép link.' : 'Không sao chép được.', error: !ok }))}><Link2 size={15} aria-hidden="true" style={{ verticalAlign: 'middle' }} /> Sao chép link</button>
          <button type="button" className={`${w3.btn} ${w3.btnO}`} disabled={!url || busy} onClick={() => void shareInvite({ title: `Mời vào nhóm ${groupTitle}`, text: created?.shareText ?? '', url })}><Share2 size={15} aria-hidden="true" style={{ verticalAlign: 'middle' }} /> Chia sẻ Zalo / Messenger / SMS</button>
          <div className={w3.card}>
            <b><Search size={15} aria-hidden="true" style={{ verticalAlign: 'middle' }} /> Truy vết người mời</b>
            <span>Mã này do <b>{by}</b> tạo.</span>
            <span>Mọi người vào bằng mã này sẽ ghi nhận “Mời bởi {shortName(by)}”.</span>
          </div>
          <div className={w3.options} style={{ marginTop: 6 }}>
            <span>
              Hết hạn:{' '}
              <SearchableSelect
                style={{ display: 'inline-flex', width: 140, verticalAlign: 'middle' }}
                height={28}
                dropdownMinWidth={140}
                searchInDropdown
                hideDropdownSearch
                clearable={false}
                options={CONNECT_INVITE_EXPIRY_OPTIONS.map((o) => ({ value: String(o.hours), label: o.label }))}
                value={String(hours)}
                onChange={(v) => setHours(Number(v))}
              />
              {' · '}Số lượt:{' '}
              <SearchableSelect
                style={{ display: 'inline-flex', width: 90, verticalAlign: 'middle' }}
                height={28}
                dropdownMinWidth={90}
                searchInDropdown
                hideDropdownSearch
                clearable={false}
                options={CONNECT_INVITE_USES_OPTIONS.map((n) => ({ value: String(n), label: String(n) }))}
                value={String(uses)}
                onChange={(v) => setUses(Number(v))}
              />
            </span>
            <W3Check checked={approval || !meta.canManage} disabled={!meta.canManage} onChange={setApproval}>Admin duyệt trước khi vào</W3Check>
            <W3Check checked>Thu hồi / tạo mã mới bất kỳ lúc nào</W3Check>
            <span className={w3.inline}>
              <button type="button" className={`${w3.btn} ${w3.btnSm}`} disabled={busy} onClick={() => void create({ hours, uses, approval: approval || !meta.canManage })}>{busy ? 'Đang tạo…' : 'Tạo mã mới'}</button>
              {created ? (
                <button type="button" className={`${w3.btn} ${w3.btnSm} ${w3.btnDanger}`} disabled={busy} onClick={() => void api.revokeLink(conversationId, created.link.id).then(() => { setCreated(undefined); setMessage({ text: 'Đã thu hồi mã.', error: false }); loadLinks(); }).catch((cause: unknown) => setMessage({ text: errorText(cause, 'Không thu hồi được.'), error: true }))}>Thu hồi</button>
              ) : null}
            </span>
            {created ? <span className={w3.mut}>Mã hiện tại: {expiryLabel(Math.max(1, Math.round((Date.parse(created.link.expiresAt) - Date.parse(created.link.createdAt)) / 3_600_000)))} (đến {dayMonth(created.link.expiresAt)}) · {created.link.maxUses ?? '∞'} lượt{created.link.requireApproval ? ' · cần duyệt' : ''}</span> : null}
          </div>
        </div>
      ) : null}
      {message ? <p className={message.error ? w3.err : w3.ok} role={message.error ? 'alert' : 'status'}>{message.text}</p> : null}
      {others.length > 0 ? (
        <div className={w3.list} aria-label="Mã khác còn hiệu lực">
          <b className={w3.section}>Mã khác còn hiệu lực</b>
          {others.map((l) => (
            <div key={l.id} className={w3.row}>
              <div className={w3.rowMain}>
                …{l.codeHint} · do {l.createdBy.name} tạo<br />
                <span className={w3.mut}>{l.usedCount}/{l.maxUses ?? '∞'} lượt · đến {dayMonth(l.expiresAt)}{l.requireApproval ? ' · cần duyệt' : ''}</span>
              </div>
              <button type="button" className={w3.textBtn} onClick={() => void api.revokeLink(conversationId, l.id).then(loadLinks).catch((cause: unknown) => setMessage({ text: errorText(cause, 'Không thu hồi được.'), error: true }))}>Thu hồi</button>
            </div>
          ))}
        </div>
      ) : null}
    </W3Sheet>
  );
}
