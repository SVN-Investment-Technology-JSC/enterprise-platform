'use client';

import { CONNECT_INVITE_EXPIRY_HOURS_OPTIONS, connectLinkNeverExpires, type ConnectCompanyLink, type ConnectScopeSettings, type ConnectStaffCapabilities, type ShareLevel, type StaffCustomer } from '@enterprise-platform/contracts-connect';
import { SearchableSelect, toast } from '@enterprise-platform/shared-ui';
import { Copy, Download, Globe, Lock, RefreshCw, Send, UserPlus, Users, X } from 'lucide-react';
import QRCode from 'qrcode';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { staffApi } from './connect-api';
import { Avatar, copyText, Dialog, useQr } from './ui-parts';
import { ConnectIcon } from './connect-icon';
import { MessageSettingsSection } from './message-settings';
import { StaffCallSettingsSection } from './meetings/staff-call-settings';
import ui from './ui.module.css';
import { WorkSettingsSection } from './work/work-settings';
import { InviteGroupSettingsBox } from './group-w3-sections';
import { ErpLinksSection } from './erp-links-admin';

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

/** Tên tệp ảnh QR tải về: "qr-anh-tho-khach-demo-abc-7k2q.png" (tên khách + mã mời, bỏ dấu). */
export function qrFileName(...parts: ReadonlyArray<string | null | undefined>): string {
  const slug = parts
    .filter((p): p is string => Boolean(p && p.trim()))
    .map((p) => fold(p).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, ''))
    .filter(Boolean)
    .join('-')
    .slice(0, 60)
    .replace(/-+$/, '');
  return `qr-${slug || 'moi'}.png`;
}

/** Tải ảnh QR (PNG dữ liệu đang vẽ) về máy. */
export function downloadQr(dataUrl: string, fileName: string): void {
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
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

/** QR + mã mời + ô link + [Sao chép link] [Tải mã QR]: dùng cho Mời khách, Gửi lại link và Cấp lại link vào. */
export function LinkActions({ link, shortCode, fileName }: { link: string; shortCode?: string | null; fileName: string }) {
  const qr = useQr(link);
  return (
    <div className={`${ui.stack} ${ui.center}`}>
      {qr ? <img className={ui.qr} src={qr} alt="Mã QR" width={196} height={196} /> : <span className={ui.qr} aria-hidden="true" />}
      <ShortCodeLine code={shortCode} />
      <input className={ui.input} readOnly value={link.replace(/^https?:\/\//, '')} aria-label="Link" onFocus={(e) => e.currentTarget.select()} style={{ fontSize: 12, textAlign: 'center' }} />
      <div className={ui.actions} style={{ width: '100%' }}>
        <button type="button" className={`${ui.btn} ${ui.primary}`} onClick={() => void copyText(link).then((ok) => notify(ok ? 'Đã sao chép link' : 'Không sao chép được', ok ? 'success' : 'error'))}>
          <ConnectIcon slot="connect.action.copy-link" icon={Copy} /> Sao chép link
        </button>
        <button type="button" className={ui.btn} disabled={!qr} onClick={() => { if (qr) downloadQr(qr, fileName); }}>
          <ConnectIcon slot="connect.action.qr-download" icon={Download} /> Tải mã QR
        </button>
      </div>
    </div>
  );
}

/** "Gửi lại link": cấp link mới cho khách (thu hồi link cũ) rồi hiện QR + link. */
export function ResendDialog({ customer, caps, onClose }: { customer: StaffCustomer; caps: ConnectStaffCapabilities; meName?: string; onClose: () => void }) {
  const [path, setPath] = useState<string>();
  const [shortCode, setShortCode] = useState<string | null>(null);
  const [expiresAt, setExpiresAt] = useState<string>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    staffApi.resendLink(customer.id).then((r) => { setPath(r.path); setShortCode(r.shortCode ?? null); setExpiresAt(r.expiresAt); }).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không tạo được link mới.'));
  }, [customer.id]);
  const link = path && caps.portalOrigin ? `${caps.portalOrigin}${path}` : undefined;
  return (
    <Dialog label="Gửi lại link" onClose={onClose} head={<LinkDialogHead title={`Link mới cho ${customer.displayName}`} subtitle={linkExpirySubtitle(expiresAt)} />}>
      {error ? <p className={ui.err} role="alert">{error}</p> : null}
      {link ? <LinkActions link={link} shortCode={shortCode} fileName={qrFileName(customer.displayName, shortCode)} /> : !error ? <p className={ui.muted}>Đang tạo link…</p> : null}
    </Dialog>
  );
}

/**
 * Dòng phụ dưới tiêu đề hộp link: "Hết hạn sau 48 giờ / 7 ngày / 30 ngày" khi link có hạn; không hết hạn (mặc định của "Hạn link mời") thì không có dòng phụ.
 */
export function linkExpirySubtitle(expiresAt: string | null | undefined, now = Date.now()): string | null {
  if (connectLinkNeverExpires(expiresAt, now)) return null;
  const hours = Math.max(1, Math.round((new Date(expiresAt as string).getTime() - now) / 3_600_000));
  return hours <= 48 ? `Hết hạn sau ${hours} giờ` : `Hết hạn sau ${Math.round(hours / 24)} ngày`;
}

/** Đầu hộp link: tiêu đề (hẹp thì xuống dòng theo từ, không đẩy rộng hộp) + hạn dùng (link không hết hạn thì không có dòng này). */
export function LinkDialogHead({ title, subtitle }: { title: string; subtitle?: string | null }) {
  return (
    <div style={{ flex: 1, minWidth: 0 }}>
      <h2 style={{ margin: 0, fontSize: 17, overflowWrap: 'anywhere' }}>{title}</h2>
      {subtitle ? <span className={ui.dialogSub}>{subtitle}</span> : null}
    </div>
  );
}

/**
 * "Cấp lại link vào": khách ĐÃ vào nhưng mất phiên/đổi máy/mất link cũ/quên mật khẩu. Link dùng MỘT lần (hạn theo "Hạn link mời"), vào lại đúng tài khoản cũ (giữ lịch sử); cấp link mới thì
 * link cũ chưa dùng hết hiệu lực. Công ty bật gửi tự động (OA) thì có nút gửi thẳng tới số của khách.
 */
export function ReentryDialog({ customer, caps, onClose }: { customer: StaffCustomer; caps: ConnectStaffCapabilities; meName?: string; onClose: () => void }) {
  const [path, setPath] = useState<string>();
  const [shortCode, setShortCode] = useState<string | null>(null);
  const [expiresAt, setExpiresAt] = useState<string>();
  const [error, setError] = useState<string>();
  const [sending, setSending] = useState(false);
  useEffect(() => {
    staffApi.reentryLink(customer.id).then((r) => { setPath(r.path); setShortCode(r.shortCode ?? null); setExpiresAt(r.expiresAt); }).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không tạo được link vào lại.'));
  }, [customer.id]);
  const link = path && caps.portalOrigin ? `${caps.portalOrigin}${path}` : undefined;
  const sendToPhone = () => {
    setSending(true);
    // Gửi tự động cấp một link MỚI (link đang hiện hết hiệu lực) rồi gửi đúng link đó tới số của khách.
    staffApi
      .reentryLink(customer.id, true)
      .then((r) => {
        setPath(r.path);
        setShortCode(r.shortCode ?? null);
        setExpiresAt(r.expiresAt);
        notify(r.zalo === 'sent' ? 'Đã gửi link tới số của khách' : 'Chưa gửi được, hãy sao chép link', r.zalo === 'sent' ? 'success' : 'error');
      })
      .catch((cause: unknown) => notify(cause instanceof Error ? cause.message : 'Không gửi được.', 'error'))
      .finally(() => setSending(false));
  };
  return (
    <Dialog label="Cấp lại link vào" onClose={onClose} head={<LinkDialogHead title={`Link vào lại cho ${customer.displayName}`} subtitle={linkExpirySubtitle(expiresAt)} />}>
      {error ? <p className={ui.err} role="alert">{error}</p> : null}
      {link ? <LinkActions link={link} shortCode={shortCode} fileName={qrFileName(customer.displayName, shortCode)} /> : !error ? <p className={ui.muted}>Đang tạo link…</p> : null}
      {link && caps.canSendZalo && customer.phone ? (
        <button type="button" className={`${ui.btn} ${ui.sm}`} disabled={sending} onClick={sendToPhone} style={{ justifySelf: 'center' }}>
          <Send size={14} /> {sending ? 'Đang gửi…' : 'Gửi tới số của khách'}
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
  ctx.fillText('Quét để trò chuyện', 512, 1160, 960);
  return canvas.toDataURL('image/png');
}

/**
 * QR / link CÔNG TY cố định (không hết hạn): ai mời được khách cũng xem, sao chép link, tải ảnh QR để in (kèm tên công ty); "Đổi mã" (thu hồi QR đã in) chỉ quản trị
 * (`caps.canRotateCompanyLink`, máy chủ cũ thì `canConfigure`; máy chủ kiểm lại). Dùng ở hộp "Mời khách" (mục QR công ty) và Cài đặt Khách hàng.
 */
export function CompanyQrPanel({ caps }: { caps: Pick<ConnectStaffCapabilities, 'portalOrigin' | 'tenantName' | 'canConfigure' | 'canRotateCompanyLink'> }) {
  const [value, setValue] = useState<ConnectCompanyLink>();
  const [error, setError] = useState<string>();
  const [confirm, setConfirm] = useState(false);
  useEffect(() => {
    staffApi.companyLink().then(setValue).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không tải được QR công ty.'));
  }, []);
  const link = value && caps.portalOrigin ? `${caps.portalOrigin}${value.path}` : undefined;
  const qr = useQr(link);
  if (error) return <p className={ui.err} role="alert">{error}</p>;
  if (!link) return <p className={ui.muted}>Đang tải…</p>;
  return (
    <div className={`${ui.stack} ${ui.center}`} aria-label="QR công ty">
      {qr ? <img className={ui.qr} src={qr} alt="QR công ty" width={196} height={196} /> : <span className={ui.qr} aria-hidden="true" />}
      <ShortCodeLine code={value?.shortCode} />
      <input className={ui.input} readOnly value={link.replace(/^https?:\/\//, '')} aria-label="Link công ty" onFocus={(e) => e.currentTarget.select()} style={{ fontSize: 12, textAlign: 'center' }} />
      <div className={ui.actions} style={{ width: '100%' }}>
        <button type="button" className={`${ui.btn} ${ui.primary}`} onClick={() => void copyText(link).then((ok) => notify(ok ? 'Đã sao chép link' : 'Không sao chép được', ok ? 'success' : 'error'))}>
          <ConnectIcon slot="connect.action.copy-link" icon={Copy} /> Sao chép link
        </button>
        <button type="button" className={ui.btn} onClick={() => void printableQr(link, caps.tenantName).then((png) => downloadQr(png, qrFileName('cong-ty', caps.tenantName)))}>
          <ConnectIcon slot="connect.action.qr-download" icon={Download} /> Tải mã QR
        </button>
      </div>
      {(caps.canRotateCompanyLink ?? caps.canConfigure) && !confirm ? <button type="button" className={ui.link} onClick={() => setConfirm(true)}><RefreshCw size={14} aria-hidden="true" /> Đổi mã</button> : null}
      {confirm ? (
        <div className={ui.actions} role="group" aria-label="Đổi mã QR công ty" style={{ width: '100%', alignItems: 'center' }}>
          <span className={ui.small}>QR đã in sẽ không dùng được nữa</span>
          <button type="button" className={`${ui.btn} ${ui.sm} ${ui.primary}`} style={{ flex: 'none' }} onClick={() => void staffApi.rotateCompanyLink().then((v) => { setValue(v); setConfirm(false); notify('Đã đổi mã QR công ty'); }).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không đổi được.'))}>Đổi mã</button>
          <button type="button" className={`${ui.btn} ${ui.sm}`} style={{ flex: 'none' }} onClick={() => setConfirm(false)}>Huỷ</button>
        </div>
      ) : null}
    </div>
  );
}

/** Lựa chọn "Hạn link mời": `none` = không hết hạn (`inviteExpiryHours: null`), còn lại là số giờ (`CONNECT_INVITE_EXPIRY_HOURS_OPTIONS`). */
const INVITE_EXPIRY_LABELS: Readonly<Record<number, string>> = { 48: '48 giờ', 168: '7 ngày', 720: '30 ngày' };
const INVITE_EXPIRY_OPTIONS = [{ value: 'none', label: 'Không hết hạn' }, ...CONNECT_INVITE_EXPIRY_HOURS_OPTIONS.map((hours) => ({ value: String(hours), label: INVITE_EXPIRY_LABELS[hours] ?? `${hours} giờ` }))];

/** Mục QR công ty trong Cài đặt Khách hàng. */
function CompanyQr({ caps }: { caps: ConnectStaffCapabilities }) {
  return (
    <div className={ui.box}>
      <div className={ui.boxHead}><span>QR công ty</span></div>
      <CompanyQrPanel caps={caps} />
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
            <label className={ui.switchRow}><input type="checkbox" checked={value.welcomeEnabled} onChange={(e) => void save({ welcomeEnabled: e.target.checked, ...(e.target.checked && !welcome.trim() ? { welcomeMessage: 'Chào anh/chị, cảm ơn anh/chị đã liên hệ. Em sẽ phản hồi ngay ạ.' } : {}) }).then(() => { if (e.target.checked && !welcome.trim()) setWelcome('Chào anh/chị, cảm ơn anh/chị đã liên hệ. Em sẽ phản hồi ngay ạ.'); })} /> <b>Tin chào tự động</b></label>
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
              <span className={ui.label}>Khách mới</span>
              <SearchableSelect
                options={(Object.keys(SHARE_LABELS) as ShareLevel[]).map((level) => ({ value: level, label: SHARE_LABELS[level].label }))}
                value={value.defaultShareLevel}
                clearable={false}
                searchInDropdown
                hideDropdownSearch
                onChange={(level) => { if (level) void save({ defaultShareLevel: level as ShareLevel }); }}
              />
            </label>
            <label className={ui.field}>
              <span className={ui.label}>Hạn link mời</span>
              <SearchableSelect
                name="inviteExpiryHours"
                options={INVITE_EXPIRY_OPTIONS}
                value={value.inviteExpiryHours ? String(value.inviteExpiryHours) : 'none'}
                clearable={false}
                searchInDropdown
                hideDropdownSearch
                onChange={(choice) => { if (choice) void save({ inviteExpiryHours: choice === 'none' ? null : Number(choice) }); }}
              />
            </label>
            <label className={ui.switchRow}><input type="checkbox" checked={value.ownersMayChangeShare} onChange={(e) => void save({ ownersMayChangeShare: e.target.checked })} /> Người phụ trách tự đổi mức chia sẻ</label>
            <label className={ui.switchRow}><input type="checkbox" checked={value.allowGroupDm} onChange={(e) => void save({ allowGroupDm: e.target.checked })} /> Nhắn riêng từ nhóm chung</label>
            <label className={ui.switchRow}><input type="checkbox" checked={value.notifyOwnerOnDm} onChange={(e) => void save({ notifyOwnerOnDm: e.target.checked })} /> Báo người phụ trách khi có người nhắn riêng</label>
            <label className={ui.switchRow}><input type="checkbox" checked={value.customerPushPreview} onChange={(e) => void save({ customerPushPreview: e.target.checked })} /> Thông báo cho khách hiện nội dung tin</label>
            {/* Quyền riêng tư của khách (cổng khách › Tin nhắn & quyền riêng tư): công ty quyết khách được tự xoá tin / xuất PDF không. */}
            <label className={ui.switchRow}><input type="checkbox" checked={value.customerAutoDeleteAllowed ?? true} onChange={(e) => void save({ customerAutoDeleteAllowed: e.target.checked })} /> Cho khách tự xoá tin nhắn</label>
            <label className={ui.switchRow}><input type="checkbox" checked={value.customerExportAllowed ?? true} onChange={(e) => void save({ customerExportAllowed: e.target.checked })} /> Cho khách xuất cuộc trò chuyện (PDF)</label>
          </div>
          <div className={ui.divider} />
          <MessageSettingsSection />
          <WorkSettingsSection />
          <StaffCallSettingsSection />
          <div className={ui.box}>
            <InviteGroupSettingsBox />
          </div>
          <div className={ui.divider} />
          <ErpLinksSection />
        </>
      ) : null}
      {error ? <p className={ui.err} role="alert">{error}</p> : null}
    </Dialog>
  );
}
