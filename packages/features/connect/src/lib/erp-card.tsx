'use client';

import { slaRemainingText, type ConnectErpCard as ErpCardData, type ConnectErpCardAction, type ConnectPortalPermission } from '@enterprise-platform/contracts-connect';
import { BarChart3, CheckCircle, FileText, Folder, Gift, Headphones, Package, Paperclip, Receipt, Wrench, type LucideIcon } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import styles from './erp-card.module.css';

/** Tên icon (chuỗi kebab trong dữ liệu thẻ, thay cho emoji trước đây) → icon Lucide. Giữ nhỏ, đúng một tên cho mỗi loại thẻ/nghiệp vụ. */
const CARD_ICONS: Readonly<Record<string, LucideIcon>> = {
  package: Package,
  receipt: Receipt,
  'file-text': FileText,
  headphones: Headphones,
  'bar-chart-3': BarChart3,
  gift: Gift,
  wrench: Wrench,
  paperclip: Paperclip,
  'check-circle': CheckCircle,
  folder: Folder,
};

/** Vẽ icon của thẻ ERP / bản ghi từ chat theo TÊN icon Lucide (`ConnectErpCard.icon`, `CONNECT_WORK_KIND_INFO[*].icon`). */
export function ConnectCardIcon({ name, size = 14 }: { readonly name: string; readonly size?: number }) {
  const Icon = CARD_ICONS[name];
  return Icon ? <Icon size={size} aria-hidden="true" /> : null;
}

/** Nguồn hiện thông tin đầu tiên ngay trên dòng tên như mẫu ("🧾 INV-2210 · 45.600.000đ", "📊 Công nợ T11 · 128.400.000đ"). */
const INLINE_FIRST = new Set<string>(['crm.payment_term', 'crm.receivable_statement']);
/** Nguồn hiện tên bản ghi cạnh mã (đơn hàng và công nợ không: dòng phụ đã nói đủ). */
const WITH_TITLE = new Set<string>(['crm.contract', 'crm.warranty', 'crm.promotion', 'maintenance.incident', 'workspace.task', 'workspace.project']);

export interface ConnectErpCardProps {
  readonly card: ErpCardData;
  /** Phía đang xem: nút chỉ hiện cho đúng phía (`audience`), đường dẫn mở theo phía. */
  readonly side: 'customer' | 'staff';
  /** Quyền cổng của khách đang xem (nút cần `documents.approve`...); vắng = không biết, vẫn hiện nút, máy chủ kiểm. */
  readonly portalPermissions?: readonly ConnectPortalPermission[];
  /** Thẻ chiếm hết bề ngang (trang chi tiết đơn, không phải bong bóng chat). */
  readonly wide?: boolean;
  /** Bấm nút trên thẻ; trả lỗi thì thẻ hiện câu lỗi. */
  readonly onAction?: (actionId: string, note?: string) => Promise<void>;
  /** Mở chi tiết (đường dẫn của phía đang xem). */
  readonly onOpen?: (path: string) => void;
}

function toneClass(tone: string | undefined): string {
  if (tone === 'danger') return styles.danger;
  if (tone === 'success') return styles.okText;
  if (tone === 'warning') return styles.warnText;
  return '';
}

function barClass(tone: string | undefined): string {
  if (tone === 'danger') return `${styles.barFill} ${styles.barDanger}`;
  if (tone === 'success') return `${styles.barFill} ${styles.barSuccess}`;
  if (tone === 'warning') return `${styles.barFill} ${styles.barWarning}`;
  if (tone === 'neutral') return `${styles.barFill} ${styles.barNeutral}`;
  return styles.barFill;
}

/** Thẻ có hạn (`dueAt`, vd. SLA của phiếu sự cố W5): tự đếm lại "SLA còn 3h12" mỗi phút giữa hai lần máy chủ làm mới thẻ. */
function useMinuteNow(enabled: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, [enabled]);
  return now;
}

const SLA_PART = /(SLA còn|Quá hạn SLA) [^·]+/;

function stageMark(state: 'done' | 'current' | 'todo'): string {
  return state === 'done' ? '●' : state === 'current' ? '◉' : '○';
}

function resolvedTime(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

/**
 * THẺ NGHIỆP VỤ ERP trong chat (dùng chung cho chat của khách, chat của nhân viên và các phần khác như bảo trì): đúng khuôn mẫu
 * "📦 SO-1042 / 12 mặt hàng · 45.600.000đ / Trạng thái: Đang giao / Xem chi tiết · Theo dõi" và "🧾 INV-2210 · 45.600.000đ / Chờ xác nhận /
 * [Xác nhận] [Yêu cầu chỉnh sửa]". Chữ luôn hiện bằng text (React tự escape); ảnh chỉ nhận https.
 */
export function ConnectErpCard({ card, side, portalPermissions, wide = false, onAction, onOpen }: ConnectErpCardProps) {
  const [noteFor, setNoteFor] = useState<ConnectErpCardAction | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const accent = card.accent === 'warning' ? styles.warning : card.accent === 'success' ? styles.success : card.accent === 'pink' ? styles.pink : '';
  const now = useMinuteNow(Boolean(card.dueAt) && !card.resolved);
  const sla = card.dueAt && !card.resolved ? slaRemainingText(card.dueAt, new Date(now)) : null;
  const liveLines = sla ? card.lines.map((line) => line.replace(SLA_PART, sla)) : card.lines;
  const inline = INLINE_FIRST.has(card.source) && liveLines.length > 0;
  const lines = inline ? liveLines.slice(1) : liveLines;
  const showTitle = WITH_TITLE.has(card.source) && card.title && card.title !== card.code;
  const actions = card.resolved ? [] : card.actions.filter((action) => action.audience === 'both' || action.audience === side);
  const path = side === 'customer' ? card.links.customerPath : card.links.staffPath;
  const canPress = (action: ConnectErpCardAction) => side !== 'customer' || !action.requiresPermission || !portalPermissions || portalPermissions.includes(action.requiresPermission);

  const press = async (action: ConnectErpCardAction, text?: string) => {
    if (!onAction) return;
    setBusy(true);
    setError(undefined);
    try {
      await onAction(action.id, text);
      setNoteFor(null);
      setNote('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Thao tác không thành công.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={`${styles.card} ${wide ? styles.wide : ''} ${accent}`} role="group" aria-label={card.code} data-erp-source={card.source}>
      <div>
        <span className={styles.head}><ConnectCardIcon name={card.icon} /> {card.code}</span>
        {showTitle ? <span className={styles.headSub}> · {card.title}</span> : null}
        {inline ? <span className={styles.headSub}> · {liveLines[0]}</span> : null}
      </div>
      {card.imageUrl && /^https:\/\//i.test(card.imageUrl) ? <img className={styles.image} src={card.imageUrl} alt="" loading="lazy" referrerPolicy="no-referrer" /> : null}
      {lines.map((line, index) => (
        <span key={index} className={index === 0 && !inline ? styles.line : styles.muted}>{line}</span>
      ))}
      {card.stages && card.stages.length > 0 ? (
        <div className={styles.stages} aria-label="Các bước">
          {card.stages.map((stage, index) => (
            <span key={`${stage.label}-${index}`} className={stage.state === 'current' ? styles.stageCurrent : undefined}>
              {index > 0 ? ' ─ ' : ''}
              {stageMark(stage.state)} {stage.label}
            </span>
          ))}
        </div>
      ) : null}
      {typeof card.progressPercent === 'number' ? (
        <div className={styles.bar} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={card.progressPercent} aria-label="Tiến độ">
          <div className={barClass(card.status?.tone)} style={{ width: `${Math.min(100, Math.max(0, card.progressPercent))}%` }} />
        </div>
      ) : null}
      {card.status ? <span className={`${styles.muted} ${toneClass(card.status.tone)}`}>{card.status.label}</span> : null}
      {card.resolved ? (
        <span className={`${styles.muted} ${styles.okText}`}>
          ✔ {card.resolved.label} · {card.resolved.byName}{card.resolved.at ? ` · ${resolvedTime(card.resolved.at)}` : ''}
          {card.resolved.note ? ` · “${card.resolved.note}”` : ''}
        </span>
      ) : null}
      {path && onOpen ? (
        <div className={styles.links}>
          <button type="button" className={styles.link} onClick={() => onOpen(path)}>
            {card.source === 'crm.order' ? 'Xem chi tiết · Theo dõi' : 'Xem chi tiết'}
          </button>
        </div>
      ) : null}
      {actions.length > 0 && onAction && !noteFor ? (
        <div className={styles.actions}>
          {actions.map((action) => (
            <button
              key={action.id}
              type="button"
              className={`${styles.action} ${action.style === 'danger' ? styles.actionDanger : ''}`}
              disabled={busy || !canPress(action)}
              title={canPress(action) ? undefined : 'Bạn chưa được cấp quyền phê duyệt chứng từ.'}
              onClick={() => (action.needsNote ? setNoteFor(action) : void press(action))}
            >
              [{action.label}]
            </button>
          ))}
        </div>
      ) : null}
      {noteFor ? (
        <div className={styles.note}>
          <textarea className={styles.noteInput} aria-label={`Ghi chú: ${noteFor.label}`} placeholder="Nội dung cần chỉnh sửa" maxLength={1000} value={note} autoFocus onChange={(event) => setNote(event.target.value)} />
          <div className={styles.noteButtons}>
            <button type="button" className={styles.btn} disabled={busy} onClick={() => { setNoteFor(null); setNote(''); }}>Huỷ</button>
            <button type="button" className={`${styles.btn} ${styles.btnPrimary}`} disabled={busy || !note.trim()} onClick={() => void press(noteFor, note.trim())}>{busy ? 'Đang gửi…' : 'Gửi'}</button>
          </div>
        </div>
      ) : null}
      {error ? <span className={styles.error} role="alert">{error}</span> : null}
    </div>
  );
}

/** Dòng thẻ trong khung chat (canh phải khi là thẻ mình gửi), có `data-message-id` để nhảy tới tin. */
export function ErpCardRow({ messageId, mine, children }: { readonly messageId: string; readonly mine: boolean; readonly children: ReactNode }) {
  return (
    <div className={mine ? `${styles.row} ${styles.rowMine}` : styles.row} data-message-id={messageId}>
      {children}
    </div>
  );
}
