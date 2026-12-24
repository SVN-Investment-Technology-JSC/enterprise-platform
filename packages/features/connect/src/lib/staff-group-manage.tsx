'use client';

import type { ConnectStaffCapabilities, StaffCustomer, StaffInvitation } from '@enterprise-platform/contracts-connect';
import { DeleteConversationDialog } from '@enterprise-platform/feature-chat';
import { SearchableSelect, toast } from '@enterprise-platform/shared-ui';
import { Copy, Link2, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { staffApi } from './connect-api';
import { ShortCodeLine } from './staff-contact';
import { Avatar, copyText, Dialog, Hint } from './ui-parts';
import ui from './ui.module.css';

function notify(message: string, kind: 'success' | 'error' = 'success'): void {
  try {
    if (kind === 'error') toast.error(message);
    else toast.success(message);
  } catch {
    /* không có Toaster */
  }
}

/**
 * "Thêm khách vào nhóm": tìm khách theo tên/số (khách trong phạm vi của mình), tích nhiều khách rồi thêm. Khách đã ở trong nhóm không hiện.
 * Bấm ra ngoài hoặc Esc là đóng.
 */
export function AddCustomersDialog({ exclude, onConfirm, onClose }: {
  /** Mã khách đã ở trong nhóm. */
  readonly exclude: readonly string[];
  readonly onConfirm: (customerIds: string[]) => Promise<unknown>;
  readonly onClose: () => void;
}) {
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<StaffCustomer[]>();
  const [picked, setPicked] = useState<Map<string, string>>(new Map());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => void staffApi.customers(q.trim()).then((list) => live && setRows(list)).catch(() => live && setRows([])), 200);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [q]);
  const skip = new Set(exclude);
  const shown = (rows ?? []).filter((c) => c.status === 'active' && !skip.has(c.id));
  const toggle = (c: { id: string; displayName: string }) =>
    setPicked((current) => {
      const next = new Map(current);
      if (next.has(c.id)) next.delete(c.id);
      else next.set(c.id, c.displayName);
      return next;
    });
  const submit = async () => {
    if (busy || picked.size === 0) return;
    setBusy(true);
    setError(undefined);
    try {
      await onConfirm([...picked.keys()]);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không thêm được khách vào nhóm.');
      setBusy(false);
    }
  };
  return (
    <Dialog label="Thêm khách vào nhóm" onClose={onClose}>
      <input className={ui.input} autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Tìm tên, số điện thoại" aria-label="Tìm khách" />
      {picked.size > 0 ? (
        <div className={ui.chips} style={{ padding: 0 }} aria-label="Khách đã chọn">
          {[...picked].map(([id, name]) => (
            <span key={id} className={ui.tag}>
              {name}
              <button type="button" className={ui.tool} style={{ width: 16, height: 16 }} aria-label={`Bỏ ${name}`} onClick={() => toggle({ id, displayName: name })}><X size={11} /></button>
            </span>
          ))}
        </div>
      ) : null}
      <div className={ui.pick} role="group" aria-label="Chọn khách">
        {!rows ? <div className={ui.empty}>Đang tải…</div> : null}
        {shown.map((c) => (
          <label key={c.id} className={ui.pickRow}>
            <input type="checkbox" checked={picked.has(c.id)} disabled={busy} onChange={() => toggle(c)} />
            <Avatar seed={c.id} name={c.displayName} size={34} />
            <span>{c.displayName}</span>
          </label>
        ))}
        {rows && shown.length === 0 ? <div className={ui.empty}>Không có khách phù hợp</div> : null}
      </div>
      {error ? <p className={ui.err} role="alert">{error}</p> : null}
      <button type="button" className={`${ui.btn} ${ui.primary}`} disabled={busy || picked.size === 0} onClick={() => void submit()}>
        {busy ? 'Đang thêm…' : picked.size > 0 ? `Thêm (${picked.size})` : 'Thêm'}
      </button>
    </Dialog>
  );
}

const LINK_DURATIONS: ReadonlyArray<{ hours: number; label: string }> = [
  { hours: 24, label: '1 ngày' },
  { hours: 72, label: '3 ngày' },
  { hours: 168, label: '7 ngày' },
  { hours: 720, label: '30 ngày' },
];

const shortDate = (iso: string) => new Date(iso).toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

/**
 * "Link tham gia nhóm" của một nhóm khách (lưu ở máy chủ qua API lời mời, không giữ trong bộ nhớ trang): tạo link (chọn thời hạn), sao chép link vừa tạo,
 * danh sách link còn hiệu lực (đuôi mã, hạn, số lượt dùng) và thu hồi. Người vào bằng link phải được trưởng/phó nhóm duyệt (mục "Chờ duyệt" của nhóm).
 * Mã đầy đủ chỉ máy chủ trả đúng một lần lúc tạo nên link cũ không sao chép lại được: cần gửi lại thì tạo link mới.
 */
export function StaffGroupLinks({ conversationId, caps }: { readonly conversationId: string; readonly caps: Pick<ConnectStaffCapabilities, 'portalOrigin'> }) {
  const [links, setLinks] = useState<StaffInvitation[]>();
  const [hours, setHours] = useState(168);
  const [created, setCreated] = useState<{ id: string; url: string; shortCode: string | null }>();
  const [busy, setBusy] = useState(false);
  const [revoking, setRevoking] = useState<StaffInvitation>();
  const [error, setError] = useState<string>();
  const load = useCallback(() => {
    staffApi
      .invitations()
      .then((list) => {
        setLinks(list.filter((i) => i.kind === 'group' && i.groupConversationId === conversationId && i.state === 'active'));
        setError(undefined);
      })
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không tải được link tham gia nhóm.'));
  }, [conversationId]);
  useEffect(() => {
    setCreated(undefined);
    load();
  }, [load]);
  const create = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const result = await staffApi.createInvitation({ kind: 'group', groupConversationId: conversationId, expiresInHours: hours, maxUses: null, label: 'Link tham gia nhóm' });
      const url = caps.portalOrigin ? `${caps.portalOrigin}${result.path}` : result.path;
      setCreated({ id: result.invitation.id, url, shortCode: result.shortCode ?? null });
      load();
      const ok = await copyText(url);
      notify(ok ? 'Đã tạo và sao chép link tham gia nhóm.' : 'Đã tạo link tham gia nhóm.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không tạo được link tham gia nhóm.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div style={{ display: 'grid', gap: 8 }} aria-label="Link tham gia nhóm">
      <span className={`${ui.small} ${ui.muted}`} style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
        Ai có link đều xin vào được; trưởng/phó nhóm duyệt ở mục Chờ duyệt. <Hint text="Mã đầy đủ chỉ hiện lúc vừa tạo. Cần gửi lại thì tạo link mới; thu hồi link cũ nếu không dùng nữa." />
      </span>
      {created ? (
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <input className={ui.input} readOnly value={created.url.replace(/^https?:\/\//, '')} aria-label="Link tham gia nhóm vừa tạo" onFocus={(e) => e.currentTarget.select()} style={{ fontSize: 12 }} />
          <button type="button" className={`${ui.icon} ${ui.iconMuted}`} aria-label="Sao chép link tham gia nhóm" title="Sao chép link tham gia nhóm" onClick={() => void copyText(created.url).then((ok) => notify(ok ? 'Đã sao chép link tham gia nhóm.' : 'Không sao chép được.', ok ? 'success' : 'error'))}>
            <Copy size={16} />
          </button>
        </div>
      ) : null}
      {created?.shortCode ? <ShortCodeLine code={created.shortCode} /> : null}
      <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
        <SearchableSelect
          style={{ flex: '0 0 auto', width: 160 }}
          height={32}
          dropdownMinWidth={160}
          searchInDropdown
          hideDropdownSearch
          clearable={false}
          options={LINK_DURATIONS.map((d) => ({ value: String(d.hours), label: d.label }))}
          value={String(hours)}
          onChange={(v) => setHours(Number(v))}
        />
        <button type="button" className={`${ui.btn} ${ui.sm}`} disabled={busy} onClick={() => void create()}>
          <Link2 size={14} /> {busy ? 'Đang tạo…' : 'Tạo link tham gia'}
        </button>
      </div>
      {links && links.length > 0 ? (
        <div style={{ display: 'grid', gap: 4 }} role="list" aria-label="Link còn hiệu lực">
          {links.map((link) => (
            <div key={link.id} role="listitem" style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12.5 }}>
              <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
                Link …{link.codeHint} · đến {shortDate(link.expiresAt)} · {link.usedCount} lượt dùng{created?.id === link.id ? ' · vừa tạo' : ''}
              </span>
              <button type="button" className={ui.link} onClick={() => setRevoking(link)}>Thu hồi</button>
            </div>
          ))}
        </div>
      ) : links ? (
        <span className={`${ui.small} ${ui.muted}`}>Chưa có link nào còn hiệu lực.</span>
      ) : null}
      {error ? <p className={ui.err} role="alert" style={{ margin: 0 }}>{error}</p> : null}
      {revoking ? (
        <DeleteConversationDialog
          title="Thu hồi link tham gia nhóm?"
          name={`Link …${revoking.codeHint}`}
          description="Người chưa vào sẽ không dùng link này được nữa. Người đã vào nhóm vẫn ở lại."
          confirmLabel="Thu hồi"
          busyLabel="Đang thu hồi…"
          errorFallback="Không thu hồi được link."
          onConfirm={async () => {
            await staffApi.revokeInvitation(revoking.id);
            if (created?.id === revoking.id) setCreated(undefined);
            load();
            notify('Đã thu hồi link tham gia nhóm.');
          }}
          onClose={() => setRevoking(undefined)}
        />
      ) : null}
    </div>
  );
}
