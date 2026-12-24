'use client';

import type { ConnectCompanyLink, ConnectScopeSettings, ConnectStaffCapabilities, ShareLevel, StaffCustomer } from '@enterprise-platform/contracts-connect';
import { SearchableSelect, toast } from '@enterprise-platform/shared-ui';
import { Copy, Download, Globe, Lock, RefreshCw, Send, UserPlus, Users, X } from 'lucide-react';
import QRCode from 'qrcode';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { staffApi } from './connect-api';
import { Avatar, copyText, Dialog, Hint, localPhone, useQr } from './ui-parts';
import { MessageSettingsSection } from './message-settings';
import { StaffCallSettingsSection } from './meetings/staff-call-settings';
import ui from './ui.module.css';
import { WorkSettingsSection } from './work/work-settings';
import { InviteGroupSettingsBox } from './group-w3-sections';

export { Hint } from './ui-parts';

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

/** Báo ngắn ở góc màn hình (Toaster của ERP); lỗi thư viện thì bỏ qua. */
function notify(message: string, kind: 'success' | 'error' = 'success'): void {
  try {
    if (kind === 'error') toast.error(message);
    else toast.success(message);
  } catch {
    /* không có Toaster: bỏ qua */
  }
}

/**
 * Chọn đồng nghiệp: gõ là ra (tìm không dấu), gợi ý người hay chọn gần đây. `multi` = false: bấm một người là xong; `multi`: tích nhiều người rồi bấm xác nhận.
 */
export function PersonPicker({ meId, title, multi = false, confirmLabel = 'Xác nhận', exclude, description, noteLabel, onConfirm, onClose }: {
  readonly meId: string;
  readonly title: string;
  readonly multi?: boolean;
  readonly confirmLabel?: string;
  readonly exclude?: readonly string[];
  /** Dòng giải thích ngắn dưới tiêu đề (vd. ai thấy gì). */
  readonly description?: string;
  /** Có thì hiện ô "lời nhắn" (không bắt buộc) gửi kèm thông báo cho người được chọn. */
  readonly noteLabel?: string;
  readonly onConfirm: (ids: string[], note?: string) => Promise<unknown> | void;
  readonly onClose: () => void;
}) {
  const [people, setPeople] = useState<Array<{ id: string; fullName: string; email: string }>>([]);
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [note, setNote] = useState('');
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
      await onConfirm(ids, note.trim() || undefined);
      rememberIds(ids);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không thực hiện được.');
      setBusy(false);
    }
  };
  return (
    <Dialog label={title} onClose={onClose}>
      {description ? <span className={ui.dialogSub} style={{ marginTop: -6 }}>{description}</span> : null}
      <input className={ui.input} autoFocus aria-label="Tìm nhân viên" placeholder="Tên nhân viên" value={query} onChange={(e) => setQuery(e.target.value)} />
      <div className={ui.pick}>
        {shown.slice(0, 80).map((p) => {
          const on = picked.includes(p.id);
          return (
            <button key={p.id} type="button" className={`${ui.pickRow} ${on ? ui.rowSel : ''}`} disabled={busy} aria-pressed={multi ? on : undefined} style={{ border: 0, background: on ? undefined : 'none', textAlign: 'left' }} onClick={() => (multi ? setPicked(on ? picked.filter((x) => x !== p.id) : [...picked, p.id]) : void run([p.id]))}>
              <Avatar seed={p.id} name={p.fullName} size={34} />
              <span style={{ display: 'grid' }}><b style={{ fontWeight: 600 }}>{p.fullName}</b><span className={ui.small + ' ' + ui.muted}>{p.email}</span></span>
            </button>
          );
        })}
        {shown.length === 0 ? <div className={ui.empty}>Không có kết quả</div> : null}
      </div>
      {noteLabel ? <textarea className={ui.input} rows={2} maxLength={300} style={{ minHeight: 48 }} aria-label={noteLabel} placeholder={`${noteLabel} (không bắt buộc)`} value={note} onChange={(e) => setNote(e.target.value)} /> : null}
      {error ? <p className={ui.err} role="alert">{error}</p> : null}
      {multi ? <button type="button" className={`${ui.btn} ${ui.primary}`} disabled={busy || picked.length === 0} onClick={() => void run(picked)}>{confirmLabel}{picked.length ? ` (${picked.length})` : ''}</button> : null}
    </Dialog>
  );
}

/** Câu mời soạn sẵn (dán vào Zalo/tin nhắn). */
export function inviteMessage(input: { customerName?: string | null; staffName?: string | null; tenantName: string; appName: string; link: string }): string {
  const hello = input.customerName ? `Chào ${input.customerName}, ` : 'Chào anh/chị, ';
  const who = input.staffName ? `${input.staffName} bên ${input.tenantName || 'chúng tôi'}` : input.tenantName || 'chúng tôi';
  return `${hello}${who} mời anh/chị trò chuyện qua app ${input.appName}. Bấm link để mở (chưa có app thì tải miễn phí): ${input.link}`;
}

/**
 * Gửi lời mời qua Zalo: điện thoại có bảng chia sẻ thì mở bảng chia sẻ (chọn Zalo); không có thì sao chép câu mời và mở Zalo tới đúng số khách (nếu biết số).
 */
export async function shareToZalo(message: string, link: string, phone?: string | null): Promise<'shared' | 'copied' | 'failed'> {
  const nav = typeof navigator === 'undefined' ? undefined : (navigator as Navigator & { share?: (data: ShareData) => Promise<void>; canShare?: (data: ShareData) => boolean });
  const mobile = typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
  if (mobile && nav?.share) {
    try {
      await nav.share({ title: 'Lời mời trò chuyện', text: message, url: link });
      return 'shared';
    } catch (cause) {
      if ((cause as { name?: string })?.name === 'AbortError') return 'shared';
    }
  }
  const copied = await copyText(message);
  if (phone && typeof window !== 'undefined') window.open(`https://zalo.me/${localPhone(phone)}`, '_blank', 'noopener,noreferrer');
  return copied ? 'copied' : 'failed';
}

/** "Mã mời: ABC-7K2Q" (khách gõ ở ô "Nhập mã mời" của app/cổng khách) + nút sao chép; không có mã thì không hiện. */
export function ShortCodeLine({ code }: { code?: string | null }) {
  if (!code) return null;
  return (
    <span className={ui.dialogSub} style={{ display: 'flex', gap: 6, alignItems: 'center', justifyContent: 'center' }}>
      Mã mời: <b style={{ letterSpacing: 1, color: 'var(--ink)' }}>{code}</b>
      <button type="button" className={ui.link} onClick={() => void copyText(code).then((ok) => notify(ok ? 'Đã sao chép mã mời' : 'Không sao chép được', ok ? 'success' : 'error'))}>Sao chép mã</button>
    </span>
  );
}

/** QR + "Gửi qua Zalo" + "Sao chép link" (+ mã mời gõ tay): dùng cho Mời khách và Gửi lại link. */
export function LinkActions({ link, message, phone, shortCode }: { link: string; message: string; phone?: string | null; shortCode?: string | null }) {
  const qr = useQr(link);
  return (
    <div className={`${ui.stack} ${ui.center}`}>
      {qr ? <img className={ui.qr} src={qr} alt="Mã QR lời mời" width={196} height={196} /> : <span className={ui.qr} aria-hidden="true" />}
      <span className={ui.dialogSub}>Đưa khách quét bằng camera hoặc Zalo</span>
      <ShortCodeLine code={shortCode} />
      <button type="button" className={`${ui.btn} ${ui.primary} ${ui.block}`} onClick={() => void shareToZalo(message, link, phone).then((r) => { if (r === 'copied') notify(phone ? 'Đã chép lời mời. Dán vào khung chat Zalo vừa mở.' : 'Đã chép lời mời. Dán vào Zalo để gửi.'); if (r === 'failed') notify('Không sao chép được. Hãy chép link bên dưới.', 'error'); })}>
        <Send size={16} /> Gửi qua Zalo
      </button>
      <button type="button" className={`${ui.btn} ${ui.block}`} onClick={() => void copyText(link).then((ok) => notify(ok ? 'Đã sao chép link' : 'Không sao chép được', ok ? 'success' : 'error'))}>
        <Copy size={16} /> Sao chép link
      </button>
      <input className={ui.input} readOnly value={link.replace(/^https?:\/\//, '')} aria-label="Link" onFocus={(e) => e.currentTarget.select()} style={{ fontSize: 12, textAlign: 'center' }} />
    </div>
  );
}

/** "Gửi lại link": cấp link mới cho khách (thu hồi link cũ) rồi hiện QR + gửi. */
export function ResendDialog({ customer, caps, meName, onClose }: { customer: StaffCustomer; caps: ConnectStaffCapabilities; meName?: string; onClose: () => void }) {
  const [path, setPath] = useState<string>();
  const [shortCode, setShortCode] = useState<string | null>(null);
  const [error, setError] = useState<string>();
  useEffect(() => {
    staffApi.resendLink(customer.id).then((r) => { setPath(r.path); setShortCode(r.shortCode ?? null); }).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không tạo được link mới.'));
  }, [customer.id]);
  const link = path && caps.portalOrigin ? `${caps.portalOrigin}${path}` : undefined;
  return (
    <Dialog label="Gửi lại link" onClose={onClose} head={<div style={{ flex: 1, minWidth: 0 }}><h2 style={{ margin: 0, fontSize: 17 }}>Link mới cho {customer.displayName}</h2><span className={ui.dialogSub}>Link mới, link cũ hết hiệu lực · mở được nhiều máy · 48 giờ</span></div>}>
      {error ? <p className={ui.err} role="alert">{error}</p> : null}
      {link ? <LinkActions link={link} shortCode={shortCode} phone={customer.phone} message={inviteMessage({ customerName: customer.displayName, staffName: meName, tenantName: caps.tenantName, appName: caps.app.name, link })} /> : !error ? <p className={ui.muted}>Đang tạo link…</p> : null}
    </Dialog>
  );
}

/**
 * "Cấp lại link vào": khách ĐÃ vào nhưng mất phiên/đổi máy/mất link cũ. Link dùng MỘT lần, 7 ngày, vào lại đúng tài khoản cũ (giữ lịch sử); cấp link mới thì link cũ chưa dùng
 * hết hiệu lực. Zalo OA đã cấu hình thì có nút gửi thẳng tới số của khách.
 */
export function ReentryDialog({ customer, caps, meName, onClose }: { customer: StaffCustomer; caps: ConnectStaffCapabilities; meName?: string; onClose: () => void }) {
  const [path, setPath] = useState<string>();
  const [shortCode, setShortCode] = useState<string | null>(null);
  const [error, setError] = useState<string>();
  const [sending, setSending] = useState(false);
  useEffect(() => {
    staffApi.reentryLink(customer.id).then((r) => { setPath(r.path); setShortCode(r.shortCode ?? null); }).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không tạo được link vào lại.'));
  }, [customer.id]);
  const link = path && caps.portalOrigin ? `${caps.portalOrigin}${path}` : undefined;
  const sendOa = () => {
    setSending(true);
    // Gửi qua Zalo OA cấp một link MỚI (link đang hiện hết hiệu lực) rồi gửi đúng link đó tới số của khách.
    staffApi
      .reentryLink(customer.id, true)
      .then((r) => {
        setPath(r.path);
        setShortCode(r.shortCode ?? null);
        notify(r.zalo === 'sent' ? 'Đã gửi link vào lại qua Zalo.' : 'Zalo chưa gửi được. Hãy gửi link bằng cách khác.', r.zalo === 'sent' ? 'success' : 'error');
      })
      .catch((cause: unknown) => notify(cause instanceof Error ? cause.message : 'Không gửi được.', 'error'))
      .finally(() => setSending(false));
  };
  return (
    <Dialog label="Cấp lại link vào" onClose={onClose} head={<div style={{ flex: 1, minWidth: 0 }}><h2 style={{ margin: 0, fontSize: 17 }}>Link vào lại cho {customer.displayName}</h2><span className={ui.dialogSub}>Dùng 1 lần · 7 ngày · vào lại đúng tài khoản cũ</span></div>}>
      {error ? <p className={ui.err} role="alert">{error}</p> : null}
      {link ? <LinkActions link={link} shortCode={shortCode} phone={customer.phone} message={inviteMessage({ customerName: customer.displayName, staffName: meName, tenantName: caps.tenantName, appName: caps.app.name, link })} /> : !error ? <p className={ui.muted}>Đang tạo link…</p> : null}
      {link && caps.canSendZalo && customer.phone ? (
        <button type="button" className={`${ui.btn} ${ui.sm}`} disabled={sending} onClick={sendOa} style={{ justifySelf: 'center' }}>
          <Send size={14} /> {sending ? 'Đang gửi…' : 'Gửi bằng Zalo OA tới số của khách'}
        </button>
      ) : null}
    </Dialog>
  );
}

/**
 * Tạo nhóm khách: tên + chọn khách (tìm theo tên/số) + thêm nhân viên. `customers` = khách chọn sẵn (nút "Tạo nhóm" ở cột thông tin một khách: nhóm gồm khách đó và
 * những nhân viên được chọn), `defaultTitle` = tên gợi ý.
 */
export function GroupDialog({ meId, customers, defaultTitle = '', onClose, onCreated }: {
  meId: string;
  customers?: ReadonlyArray<{ id: string; displayName: string }>;
  defaultTitle?: string;
  onClose: () => void;
  onCreated: (conversationId: string) => void;
}) {
  const [title, setTitle] = useState(defaultTitle);
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<StaffCustomer[]>([]);
  const [picked, setPicked] = useState<Map<string, string>>(() => new Map((customers ?? []).map((c) => [c.id, c.displayName])));
  const [staffIds, setStaffIds] = useState<string[]>([]);
  const [staffPick, setStaffPick] = useState(false);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => void staffApi.customers(q.trim()).then(setRows).catch(() => setRows([])), 200);
    return () => clearTimeout(timer);
  }, [q]);
  const toggle = (c: { id: string; displayName: string }) => setPicked((current) => {
    const next = new Map(current);
    if (next.has(c.id)) next.delete(c.id);
    else next.set(c.id, c.displayName);
    return next;
  });
  const create = async () => {
    setBusy(true);
    try {
      const group = await staffApi.createGroup({ title: title.trim(), customerIds: [...picked.keys()], staffUserIds: staffIds });
      onCreated(group.id);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không tạo được nhóm.');
      setBusy(false);
    }
  };
  return (
    <Dialog label="Tạo nhóm khách" onClose={onClose}>
      <label className={ui.field}><span className={ui.label}>Tên nhóm</span><input className={ui.input} autoFocus value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} placeholder="Nhóm Phúc Thịnh Solar" /></label>
      <label className={ui.field}><span className={ui.label}>Khách</span><input className={ui.input} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Tìm tên, số điện thoại" aria-label="Tìm khách" /></label>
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
        {rows.filter((c) => c.status === 'active').map((c) => (
          <label key={c.id} className={ui.pickRow}>
            <input type="checkbox" checked={picked.has(c.id)} onChange={() => toggle(c)} />
            <Avatar seed={c.id} name={c.displayName} size={34} />
            <span>{c.displayName}</span>
          </label>
        ))}
        {rows.length === 0 ? <div className={ui.empty}>Không có khách</div> : null}
      </div>
      <div className={ui.actions} style={{ alignItems: 'center' }}>
        <span className={`${ui.muted} ${ui.small}`}>{picked.size} khách{staffIds.length ? ` · ${staffIds.length} nhân viên` : ''}</span>
        <button type="button" className={`${ui.btn} ${ui.sm}`} style={{ flex: 'none' }} onClick={() => setStaffPick(true)}><UserPlus size={14} /> Nhân viên</button>
      </div>
      {error ? <p className={ui.err} role="alert">{error}</p> : null}
      <button type="button" className={`${ui.btn} ${ui.primary}`} disabled={busy || !title.trim()} onClick={() => void create()}>Tạo nhóm</button>
      {staffPick ? <PersonPicker meId={meId} title="Thêm nhân viên" multi confirmLabel="Thêm" exclude={staffIds} onConfirm={(ids) => setStaffIds([...new Set([...staffIds, ...ids])])} onClose={() => setStaffPick(false)} /> : null}
    </Dialog>
  );
}

/** Ảnh QR in được (PNG lớn, có tên công ty và dòng hướng dẫn bên dưới). */
async function printableQr(link: string, tenantName: string): Promise<string> {
  const qr = await QRCode.toDataURL(link, { margin: 2, width: 1024, errorCorrectionLevel: 'Q' });
  if (typeof document === 'undefined') return qr;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return qr;
  const image = new Image();
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error('qr'));
    image.src = qr;
  }).catch(() => undefined);
  canvas.width = 1024;
  canvas.height = 1200;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, 0, 0, 1024, 1024);
  ctx.fillStyle = '#121c2b';
  ctx.textAlign = 'center';
  ctx.font = '600 52px system-ui, sans-serif';
  ctx.fillText(tenantName.slice(0, 36), 512, 1095, 960);
  ctx.fillStyle = '#5d6b7e';
  ctx.font = '36px system-ui, sans-serif';
  ctx.fillText('Quét để trò chuyện qua app SVN ERP', 512, 1160, 960);
  return canvas.toDataURL('image/png');
}

/** QR CÔNG TY cố định (chỉ quản trị): xem, tải PNG để in, sao chép link, đổi mã. */
function CompanyQr({ caps }: { caps: ConnectStaffCapabilities }) {
  const [value, setValue] = useState<ConnectCompanyLink>();
  const [error, setError] = useState<string>();
  const [confirm, setConfirm] = useState(false);
  useEffect(() => {
    staffApi.companyLink().then(setValue).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không tải được QR công ty.'));
  }, []);
  const link = value && caps.portalOrigin ? `${caps.portalOrigin}${value.path}` : undefined;
  const qr = useQr(link);
  return (
    <div className={ui.box}>
      <div className={ui.boxHead}><span style={{ display: 'flex', gap: 4, alignItems: 'center' }}>QR công ty <Hint text="In lên danh thiếp, hồ sơ năng lực, website, quầy. Ai quét cũng vào mục Chờ nhận; người bấm Nhận là người phụ trách." /></span></div>
      {error ? <p className={ui.err} role="alert">{error}</p> : null}
      {link ? (
        <div className={`${ui.stack} ${ui.center}`}>
          {qr ? <img className={ui.qr} src={qr} alt="QR công ty" width={196} height={196} /> : <span className={ui.qr} aria-hidden="true" />}
          <ShortCodeLine code={value?.shortCode} />
          <div className={ui.actions} style={{ width: '100%' }}>
            <button type="button" className={`${ui.btn} ${ui.sm}`} onClick={() => void printableQr(link, caps.tenantName).then((png) => { const a = document.createElement('a'); a.href = png; a.download = 'qr-cong-ty.png'; a.click(); })}><Download size={14} /> Tải QR</button>
            <button type="button" className={`${ui.btn} ${ui.sm}`} onClick={() => void copyText(link).then((ok) => notify(ok ? 'Đã sao chép link' : 'Không sao chép được', ok ? 'success' : 'error'))}><Copy size={14} /> Link</button>
            <button type="button" className={`${ui.btn} ${ui.sm}`} onClick={() => setConfirm(true)}><RefreshCw size={14} /> Đổi mã</button>
          </div>
          {confirm ? (
            <div className={ui.note} role="alertdialog" aria-label="Đổi mã QR công ty" style={{ textAlign: 'left', width: '100%' }}>
              <span>QR đã in sẽ không dùng được nữa. Đổi mã?</span>
              <div className={ui.actions}>
                <button type="button" className={`${ui.btn} ${ui.sm} ${ui.primary}`} onClick={() => void staffApi.rotateCompanyLink().then((v) => { setValue(v); setConfirm(false); notify('Đã đổi mã QR công ty'); }).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không đổi được.'))}>Đổi mã</button>
                <button type="button" className={`${ui.btn} ${ui.sm}`} onClick={() => setConfirm(false)}>Huỷ</button>
              </div>
            </div>
          ) : null}
        </div>
      ) : !error ? <p className={ui.muted}>Đang tải…</p> : null}
    </div>
  );
}

/** Cài đặt Khách hàng (chỉ quản trị): QR công ty, tin chào tự động, mặc định chia sẻ và các tuỳ chọn nâng cao. */
export function SettingsDialog({ caps, onClose }: { caps: ConnectStaffCapabilities; onClose: () => void }) {
  const [value, setValue] = useState<ConnectScopeSettings>();
  const [welcome, setWelcome] = useState('');
  const [error, setError] = useState<string>();
  useEffect(() => {
    staffApi.settings().then((v) => { setValue(v); setWelcome(v.welcomeMessage ?? ''); }).catch(() => setError('Không tải được cài đặt.'));
  }, []);
  const save = (patch: Partial<ConnectScopeSettings>) => staffApi.saveSettings(patch).then((v) => { setValue(v); setError(undefined); }).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không lưu được.'));
  return (
    <Dialog label="Cài đặt Khách hàng" onClose={onClose} wide>
      <CompanyQr caps={caps} />
      <div className={ui.divider} />
      {value ? (
        <>
          <div className={ui.box}>
            <label className={ui.switchRow}><input type="checkbox" checked={value.welcomeEnabled} onChange={(e) => void save({ welcomeEnabled: e.target.checked, ...(e.target.checked && !welcome.trim() ? { welcomeMessage: 'Chào anh/chị, cảm ơn anh/chị đã liên hệ. Em sẽ phản hồi ngay ạ.' } : {}) }).then(() => { if (e.target.checked && !welcome.trim()) setWelcome('Chào anh/chị, cảm ơn anh/chị đã liên hệ. Em sẽ phản hồi ngay ạ.'); })} /> <b>Tin chào tự động</b> <Hint text="Gửi một lần khi khách vào lần đầu, dưới tên người phụ trách (khách quét QR công ty thì dưới tên công ty)." /></label>
            {value.welcomeEnabled ? (
              <>
                <textarea className={ui.input} rows={3} maxLength={1000} aria-label="Nội dung tin chào" value={welcome} onChange={(e) => setWelcome(e.target.value)} />
                <div className={ui.actions}><button type="button" className={`${ui.btn} ${ui.sm}`} style={{ flex: 'none' }} disabled={welcome.trim() === value.welcomeMessage} onClick={() => void save({ welcomeMessage: welcome }).then(() => notify('Đã lưu tin chào'))}>Lưu</button></div>
              </>
            ) : null}
          </div>
          <div className={ui.divider} />
          <div className={ui.box}>
            <label className={ui.field}>
              <span className={ui.label}>Khách mới <Hint text="Mức chia sẻ mặc định của khách mới. Người mời là người phụ trách." /></span>
              <SearchableSelect
                options={(Object.keys(SHARE_LABELS) as ShareLevel[]).map((level) => ({ value: level, label: SHARE_LABELS[level].label }))}
                value={value.defaultShareLevel}
                clearable={false}
                searchInDropdown
                hideDropdownSearch
                onChange={(level) => { if (level) void save({ defaultShareLevel: level as ShareLevel }); }}
              />
            </label>
            <label className={ui.switchRow}><input type="checkbox" checked={value.ownersMayChangeShare} onChange={(e) => void save({ ownersMayChangeShare: e.target.checked })} /> Người phụ trách tự đổi mức chia sẻ <Hint text="Tắt: chỉ người quản lý hộp thư khách đổi được." /></label>
            <label className={ui.switchRow}><input type="checkbox" checked={value.allowGroupDm} onChange={(e) => void save({ allowGroupDm: e.target.checked })} /> Nhắn riêng từ nhóm chung <Hint text="Thành viên một nhóm có khách được nhắn riêng với khách đó." /></label>
            <label className={ui.switchRow}><input type="checkbox" checked={value.notifyOwnerOnDm} onChange={(e) => void save({ notifyOwnerOnDm: e.target.checked })} /> Báo người phụ trách khi có người nhắn riêng</label>
            <label className={ui.switchRow}><input type="checkbox" checked={value.customerPushPreview} onChange={(e) => void save({ customerPushPreview: e.target.checked })} /> Thông báo cho khách hiện nội dung tin <Hint text="Tắt: khách chỉ thấy có tin mới. Khách tự tắt được riêng." /></label>
            {/* Quyền riêng tư của khách (cổng khách › Tin nhắn & quyền riêng tư): công ty quyết khách được tự xoá tin / xuất PDF không. */}
            <label className={ui.switchRow}><input type="checkbox" checked={value.customerAutoDeleteAllowed ?? true} onChange={(e) => void save({ customerAutoDeleteAllowed: e.target.checked })} /> Cho khách tự xoá tin nhắn <Hint text="Khách chọn tự xoá tin mình gửi sau 24 giờ / 7 ngày / 30 ngày. Hết hạn thì nhân viên chỉ thấy “Tin đã tự xoá”; dữ liệu vẫn lưu cho kiểm toán." /></label>
            <label className={ui.switchRow}><input type="checkbox" checked={value.customerExportAllowed ?? true} onChange={(e) => void save({ customerExportAllowed: e.target.checked })} /> Cho khách xuất cuộc trò chuyện (PDF) <Hint text="Khách tải bản PDF những gì họ đang thấy trong một cuộc trò chuyện (không có ghi chú nội bộ)." /></label>
          </div>
          <div className={ui.divider} />
          <MessageSettingsSection />
          <WorkSettingsSection />
          <StaffCallSettingsSection />
          <div className={ui.box}>
            <InviteGroupSettingsBox />
          </div>
        </>
      ) : null}
      {error ? <p className={ui.err} role="alert">{error}</p> : null}
    </Dialog>
  );
}
