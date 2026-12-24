'use client';

import {
  formatDate,
  formatDayMonth,
  formatVnd,
  type ConnectOrderDetail,
  type ConnectOrderListResponse,
  type ConnectOrderSummary,
  type ConnectPaymentTermAck,
} from '@enterprise-platform/contracts-connect';
import type { CrmPortalDocument, CrmPortalPaymentTerm, CrmPortalTimelineStep } from '@enterprise-platform/contracts-integration';
import { SearchableSelect } from '@enterprise-platform/shared-ui';
import { CheckCircle, ChevronLeft, Circle, CircleDot, ClipboardList, FileSpreadsheet, FileText, Gift, Image as ImageIcon, MessageCircle, Receipt, Search, XCircle } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { customerCrmApi } from './crm-api';
import styles from './customer-orders.module.css';

type Kpi = 'all' | 'active' | 'late' | 'action';
type Tab = 'progress' | 'contract' | 'documents' | 'payment';

const TABS: readonly { key: Tab; label: string }[] = [
  { key: 'progress', label: 'Tiến độ' },
  { key: 'contract', label: 'Hợp đồng' },
  { key: 'documents', label: 'Chứng từ' },
  { key: 'payment', label: 'Thanh toán' },
];

const STATE_TEXT: Record<Exclude<ConnectOrderListResponse['state'], 'ok'>, string> = {
  not_linked: 'Doanh nghiệp chưa gắn tài khoản của bạn với hồ sơ khách hàng. Nhắn doanh nghiệp để được xem đơn hàng.',
  no_permission: 'Bạn chưa được cấp quyền xem đơn hàng / hóa đơn. Liên hệ doanh nghiệp để được cấp quyền.',
  unavailable: 'Doanh nghiệp chưa bật quản lý đơn hàng trên kênh này.',
};

function tagLabel(order: Pick<ConnectOrderSummary, 'stageLabel' | 'late' | 'lateDays' | 'closed'>): string {
  return order.late && !order.closed ? `${order.stageLabel} · TRỄ ${order.lateDays} ngày` : order.stageLabel;
}

function contractLine(order: Pick<ConnectOrderSummary, 'contract'>): string | null {
  if (!order.contract) return null;
  return `${order.contract.code} ${order.contract.signed ? 'Đã ký' : 'Chờ ký'}`;
}

function Bar({ percent, tone }: { readonly percent: number; readonly tone: string }) {
  return (
    <div className={styles.bar} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
      <div className={`${styles.fill} ${styles[`fill_${tone}`] ?? ''}`} style={{ width: `${Math.min(100, Math.max(0, percent))}%` }} />
    </div>
  );
}

function docIcon(document: Pick<CrmPortalDocument, 'contentType' | 'fileName' | 'typeName'>): ReactNode {
  const type = `${document.contentType ?? ''} ${document.fileName ?? ''}`.toLowerCase();
  if (/hoá đơn|hóa đơn|invoice/i.test(document.typeName ?? '')) return <Receipt size={16} />;
  if (type.includes('pdf')) return <FileText size={16} />;
  if (type.includes('image')) return <ImageIcon size={16} />;
  if (/sheet|excel|xlsx?|csv/.test(type)) return <FileSpreadsheet size={16} />;
  return <ClipboardList size={16} />;
}

const stepIcon = (state: CrmPortalTimelineStep['state']): ReactNode =>
  state === 'done' ? <CheckCircle size={14} style={{ verticalAlign: 'middle' }} /> : state === 'current' ? <CircleDot size={14} style={{ verticalAlign: 'middle' }} /> : state === 'cancelled' ? <XCircle size={14} style={{ verticalAlign: 'middle' }} /> : <Circle size={14} style={{ verticalAlign: 'middle' }} />;

/** Danh sách đơn (mẫu màn 25): 4 ô Tổng đơn / Đang thực hiện / Trễ hạn / Cần bạn xử lý, mỗi đơn một thẻ có thanh tiến độ, hợp đồng, số tin chưa đọc. */
function OrderList({ data, onOpen }: { readonly data: ConnectOrderListResponse; readonly onOpen: (order: ConnectOrderSummary) => void }) {
  const [filter, setFilter] = useState<Kpi>('all');
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const q = query.trim().toLocaleLowerCase('vi');
  const orders = data.orders.filter((order) => {
    if (filter === 'active' && order.closed) return false;
    if (filter === 'late' && !(order.late && !order.closed)) return false;
    if (filter === 'action' && !(order.customerActions.length > 0 && !order.closed)) return false;
    return !q || `${order.code} ${order.title} ${order.contract?.code ?? ''}`.toLocaleLowerCase('vi').includes(q);
  });
  const kpi = (key: Kpi, className: string, value: number, label: string) => (
    <button type="button" className={`${styles.kpi} ${className}`} aria-pressed={filter === key} onClick={() => setFilter(filter === key ? 'all' : key)}>
      <b>{value}</b>
      {label}
    </button>
  );
  return (
    <>
      <div className={styles.top}>
        <span className={styles.topTitle}>Đơn hàng của tôi</span>
        <button type="button" className={styles.topButton} aria-label="Tìm đơn" aria-pressed={searching} onClick={() => setSearching((v) => !v)}><Search size={18} /></button>
      </div>
      <div className={styles.body}>
        {searching ? <input className={styles.search} autoFocus aria-label="Tìm đơn hàng" placeholder="Tìm mã đơn, nội dung, hợp đồng…" value={query} onChange={(event) => setQuery(event.target.value)} /> : null}
        <div className={styles.kpis}>
          {kpi('all', styles.kpiTotal, data.kpis.total, 'Tổng đơn')}
          {kpi('active', styles.kpiActive, data.kpis.inProgress, 'Đang thực hiện')}
          {kpi('late', styles.kpiLate, data.kpis.late, 'Trễ hạn')}
          {kpi('action', styles.kpiAction, data.kpis.needsAction, 'Cần bạn xử lý')}
        </div>
        {orders.map((order) => (
          <button key={order.id} type="button" className={styles.order} onClick={() => onOpen(order)}>
            <b>{order.code}</b> · {order.title}
            <br />
            <span className={`${styles.tag} ${styles[`tag_${order.tone}`] ?? ''}`}>{tagLabel(order)}</span>
            {order.stage === 'cancelled' ? null : <Bar percent={order.progressPercent} tone={order.tone} />}
            <span className={styles.mut}>{order.summaryLine}</span>
            <div className={styles.orderFoot}>
              <span className={styles.mut}>{contractLine(order) ?? ''}</span>
              {order.chat.unread > 0 ? <span className={styles.badge}>{order.chat.unread} tin</span> : null}
            </div>
          </button>
        ))}
        {orders.length === 0 ? <div className={styles.empty}>{data.orders.length === 0 ? 'Chưa có đơn hàng nào.' : 'Không có đơn nào khớp.'}</div> : null}
      </div>
    </>
  );
}

function Timeline({ order, onAsk }: { readonly order: ConnectOrderDetail; readonly onAsk: () => void }) {
  return (
    <>
      {order.timeline.map((step) => (
        <div key={step.key} className={`${styles.step} ${step.state === 'cancelled' ? styles.stepCancelled : ''}`}>
          {stepIcon(step.state)} <b>{step.label}</b>
          {step.date ? <> · {step.planned ? 'dự kiến ' : ''}{step.planned && step.key.startsWith('delivery') ? <b>{formatDayMonth(step.date)}</b> : formatDayMonth(step.date)}</> : null}
          {step.key === 'contract' && step.note && step.state === 'done' ? ` (${step.note})` : null}
          {typeof step.progressPercent === 'number' ? <> · {step.progressPercent}%<Bar percent={step.progressPercent} tone={order.tone} /></> : null}
          {step.substeps && step.substeps.length > 0 && step.state === 'current' ? (
            <span className={`${styles.mut} ${styles.stepNote}`}>{[...step.substeps.map((s) => `✔ ${s.label}`), `◉ ${order.stageLabel}`].join(' · ')}</span>
          ) : null}
          {step.note && !(step.key === 'contract' && step.state === 'done') ? <span className={`${styles.mut} ${styles.stepNote}`}>{step.note}</span> : null}
        </div>
      ))}
      <div className={styles.card}>
        <MessageCircle size={16} style={{ verticalAlign: 'middle' }} /> Có thắc mắc về tiến độ đơn này?
        <br />
        <span className={styles.cardActions}>
          <button type="button" className={styles.textAction} onClick={onAsk}>[Hỏi nhà máy]</button>
        </span>
      </div>
    </>
  );
}

function DocumentRows({ order, documents, onOpenDocument }: { readonly order: ConnectOrderDetail; readonly documents: readonly CrmPortalDocument[]; readonly onOpenDocument: (id: string) => void }) {
  if (documents.length === 0) return <div className={styles.mut}>Chưa có chứng từ nào doanh nghiệp chia sẻ cho đơn {order.code}.</div>;
  return (
    <>
      {documents.map((document) => (
        <button key={document.id} type="button" className={`${styles.row} ${styles.rowButton}`} onClick={() => onOpenDocument(document.id)}>
          <span aria-hidden="true">{docIcon(document)}</span>
          <span>{document.name}{document.typeName ? <span className={styles.mut}> · {document.typeName}</span> : null}</span>
          <span className={`${styles.mut} ${styles.right}`}>{formatDayMonth(document.updatedAt)}</span>
        </button>
      ))}
    </>
  );
}

function TermRow({ term, ack, canApprove, onAck }: { readonly term: CrmPortalPaymentTerm; readonly ack: ConnectPaymentTermAck | undefined; readonly canApprove: boolean; readonly onAck: (term: CrmPortalPaymentTerm, actionId: 'confirm' | 'request_change', note?: string) => Promise<void> }) {
  const [noting, setNoting] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const open = !term.paid && (term.status === 'DUE' || term.status === 'INVOICED');
  const run = async (actionId: 'confirm' | 'request_change', text?: string) => {
    setBusy(true);
    setError(undefined);
    try {
      await onAck(term, actionId, text);
      setNoting(false);
      setNote('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không gửi được.');
    } finally {
      setBusy(false);
    }
  };
  const percent = term.percent ? ` ${String(term.percent).replace('.', ',')}%` : '';
  const name = /\d\s*%/.test(term.name) ? term.name : `${term.name}${percent}`;
  return (
    <>
      <div className={styles.row}>
        {term.paid ? <CheckCircle size={14} /> : <Circle size={14} />} {name} · {formatVnd(term.amount)}
        <span className={`${styles.right} ${styles.mut}`}>{term.dueDate ? formatDayMonth(term.dueDate) : term.conditionLabel.toLowerCase()}</span>
      </div>
      {ack ? <div className={styles.mut}>{ack.state === 'confirmed' ? '✔ Đã xác nhận' : '✎ Đã yêu cầu chỉnh sửa'} · {ack.byName} · {formatDayMonth(ack.at)}{ack.note ? ` · “${ack.note}”` : ''}</div> : null}
      {open && !ack && canApprove && !noting ? (
        <div className={styles.cardActions}>
          <button type="button" className={styles.textAction} disabled={busy} onClick={() => void run('confirm')}>[Xác nhận]</button>
          <button type="button" className={styles.textAction} disabled={busy} onClick={() => setNoting(true)}>[Yêu cầu chỉnh sửa]</button>
        </div>
      ) : null}
      {noting ? (
        <div className={styles.noteBox}>
          <textarea className={styles.noteInput} aria-label="Nội dung cần chỉnh sửa" placeholder="Nội dung cần chỉnh sửa" maxLength={1000} value={note} onChange={(event) => setNote(event.target.value)} />
          <div className={styles.cardActions}>
            <button type="button" className={styles.btn} disabled={busy} onClick={() => setNoting(false)}>Huỷ</button>
            <button type="button" className={`${styles.btn} ${styles.btnPrimary}`} disabled={busy || !note.trim()} onClick={() => void run('request_change', note.trim())}>Gửi</button>
          </div>
        </div>
      ) : null}
      {error ? <div className={styles.error} role="alert">{error}</div> : null}
    </>
  );
}

function Payment({ order, onAck }: { readonly order: ConnectOrderDetail; readonly onAck: (term: CrmPortalPaymentTerm, actionId: 'confirm' | 'request_change', note?: string) => Promise<void> }) {
  const acks = new Map(order.acks.map((ack) => [ack.termId, ack]));
  return (
    <>
      <b className={styles.section}>Thanh toán</b>
      {order.payment.terms.map((term) => <TermRow key={term.id} term={term} ack={acks.get(term.id)} canApprove={order.canApprove} onAck={onAck} />)}
      <Bar percent={order.payment.paidPercent} tone="success" />
      <span className={styles.mut}>Đã thanh toán {order.payment.paidPercent}% · Còn phải trả {formatVnd(order.payment.outstanding)}</span>
      {order.payment.terms.length > 0 && !order.canApprove ? <div className={styles.mut}>Xác nhận đợt thanh toán cần quyền "Phê duyệt chứng từ".</div> : null}
    </>
  );
}

function Contract({ order, onOpenDocument, onAck }: { readonly order: ConnectOrderDetail; readonly onOpenDocument: (id: string) => void; readonly onAck: (term: CrmPortalPaymentTerm, actionId: 'confirm' | 'request_change', note?: string) => Promise<void> }) {
  const contract = order.contractDetail;
  if (!contract) return <div className={styles.mut}>Đơn {order.code} chưa có hợp đồng.</div>;
  return (
    <>
      <div className={`${styles.card} ${contract.signed ? styles.cardSigned : ''}`}>
        <b><FileText size={14} style={{ verticalAlign: 'middle' }} /> {contract.code}</b> {contract.signed ? `Đã ký${contract.signedDate ? ` ${formatDayMonth(contract.signedDate)}` : ''}` : 'Chờ ký'}
        <br />Giá trị: <b>{formatVnd(contract.value)}</b> (đã gồm VAT)
        <br />Hiệu lực: {formatDate(contract.validFrom)}{contract.validTo ? ` → ${formatDate(contract.validTo)}` : ''}
        <br />
        <span className={styles.cardActions}>
          <button type="button" className={styles.textAction} disabled={!contract.documentId} onClick={() => contract.documentId && onOpenDocument(contract.documentId)}>[Xem PDF]</button>
          <button type="button" className={styles.textAction} disabled={!contract.documentId} onClick={() => contract.documentId && onOpenDocument(contract.documentId)}>[Tải về]</button>
          <span className={styles.textAction}>[Phụ lục ({contract.appendixCount})]</span>
        </span>
      </div>
      <b>Điều khoản chính</b>
      <br />
      <span className={styles.mut}>{contract.mainTerms.length > 0 ? contract.mainTerms.join(' · ') : contract.title}</span>
      <br />
      <Payment order={order} onAck={onAck} />
      <b className={styles.section}>Chứng từ liên quan</b>
      <DocumentRows order={order} documents={order.documents.filter((document) => document.id !== contract.documentId)} onOpenDocument={onOpenDocument} />
    </>
  );
}

/** Chi tiết một đơn (mẫu màn 26–27): hộp trễ hạn, 4 tab Tiến độ · Hợp đồng · Chứng từ · Thanh toán, nút 💬 / [Hỏi nhà máy]. */
function OrderDetail({ orderId, onBack, onOpenConversation }: { readonly orderId: string; readonly onBack: () => void; readonly onOpenConversation?: (conversationId: string) => void }) {
  const [order, setOrder] = useState<ConnectOrderDetail>();
  const [tab, setTab] = useState<Tab>('progress');
  const [error, setError] = useState<string>();
  const load = useCallback(() => customerCrmApi.order(orderId).then((value) => { setOrder(value); setError(undefined); }).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không tải được đơn hàng.')), [orderId]);
  useEffect(() => void load(), [load]);
  const ask = () => void customerCrmApi.orderChat(orderId).then((result) => onOpenConversation?.(result.conversationId)).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không mở được chat của đơn.'));
  const openDocument = (documentId: string) =>
    void customerCrmApi.documentUrl(orderId, documentId).then((result) => window.open(result.url, '_blank', 'noopener,noreferrer')).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không mở được chứng từ.'));
  const ack = async (term: CrmPortalPaymentTerm, actionId: 'confirm' | 'request_change', note?: string) => {
    await customerCrmApi.ackTerm(orderId, term.id, actionId, note);
    await load();
  };
  return (
    <>
      <div className={styles.top}>
        <button type="button" className={styles.topButton} aria-label="Quay lại danh sách đơn" onClick={onBack}><ChevronLeft size={20} aria-hidden="true" /></button>
        <span className={styles.topTitle}>{order ? `${order.code} · ${tab === 'contract' ? 'Hợp đồng' : order.title}` : 'Đơn hàng'}</span>
        {onOpenConversation ? <button type="button" className={styles.topButton} aria-label="Chat về đơn này" title="Chat về đơn này" onClick={ask}><MessageCircle size={18} /></button> : null}
      </div>
      <div className={styles.body}>
        {error ? <div className={styles.error} role="alert">{error}</div> : null}
        {!order && !error ? <div className={styles.empty}>Đang tải…</div> : null}
        {order ? (
          <>
            {order.delay && order.delay.lateDays > 0 ? (
              <div className={styles.delay} role="status">
                ⚠ Trễ {order.delay.lateDays} ngày so với kế hoạch{order.delay.revisedDate ? <> · giao mới dự kiến <b>{formatDayMonth(order.delay.revisedDate)}</b></> : null}
                <br />
                <span className={styles.mut}>{[order.delay.reason ? `Lý do: ${order.delay.reason}.` : null, order.ownerName ? `Phụ trách: ${order.ownerName}` : null].filter(Boolean).join(' ')}</span>
              </div>
            ) : order.ownerName ? <div className={`${styles.mut} ${styles.owner}`}>Phụ trách: {order.ownerName}</div> : null}
            <div className={styles.tabs} role="tablist" aria-label="Chi tiết đơn">
              {TABS.map((item) => (
                <button key={item.key} type="button" role="tab" className={styles.tab} aria-selected={tab === item.key} onClick={() => setTab(item.key)}>
                  {tab === item.key ? <b>{item.label}</b> : item.label}
                </button>
              ))}
            </div>
            {tab === 'progress' ? <Timeline order={order} onAsk={ask} /> : null}
            {tab === 'contract' ? <Contract order={order} onOpenDocument={openDocument} onAck={ack} /> : null}
            {tab === 'documents' ? <DocumentRows order={order} documents={order.documents} onOpenDocument={openDocument} /> : null}
            {tab === 'payment' ? <Payment order={order} onAck={ack} /> : null}
          </>
        ) : null}
      </div>
    </>
  );
}

/**
 * Tab "Đơn hàng" của khách (thanh tab dưới cổng khách / app: Chat · Đơn hàng · Danh bạ · Cài đặt). Phần W1 gắn vào chỗ `ordersTab` của cổng khách.
 * Quyền: khách phải được doanh nghiệp gắn với hồ sơ khách hàng CRM và có quyền "Xem đơn hàng / hóa đơn"; máy chủ lọc theo đúng khách hàng đó.
 */
export function CustomerOrdersTab({ onOpenConversation, initialOrderId = null, onOrderChange }: {
  /** Mở hội thoại (💬 / [Hỏi nhà máy]): nơi gắn chuyển sang tab Chat và mở hội thoại này. */
  readonly onOpenConversation?: (conversationId: string) => void;
  /** Mở thẳng một đơn (từ thẻ chat "Xem chi tiết · Theo dõi" `/<mã-dn>/don-hang/<id>`). */
  readonly initialOrderId?: string | null;
  /** Đơn đang mở đổi (để nơi gắn đồng bộ đường dẫn); null = danh sách. */
  readonly onOrderChange?: (orderId: string | null) => void;
}) {
  const [data, setData] = useState<ConnectOrderListResponse>();
  const [error, setError] = useState<string>();
  const [open, setOpen] = useState<string | null>(initialOrderId);
  useEffect(() => setOpen(initialOrderId), [initialOrderId]);
  const load = useCallback(() => customerCrmApi.orders().then((value) => { setData(value); setError(undefined); }).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không tải được đơn hàng.')), []);
  useEffect(() => {
    if (!open) void load();
  }, [load, open]);
  const select = (id: string | null) => {
    setOpen(id);
    onOrderChange?.(id);
  };
  return (
    <section className={styles.screen} aria-label="Đơn hàng">
      {open ? (
        <OrderDetail orderId={open} onBack={() => select(null)} onOpenConversation={onOpenConversation} />
      ) : data?.state === 'ok' ? (
        <OrderList data={data} onOpen={(order) => select(order.id)} />
      ) : (
        <>
          <div className={styles.top}>
            <span className={styles.topTitle}>Đơn hàng của tôi</span>
          </div>
          <div className={styles.body}>
            {error ? <div className={styles.error} role="alert">{error}</div> : null}
            {!data && !error ? <div className={styles.empty}>Đang tải…</div> : null}
            {data ? <div className={styles.empty}>{STATE_TEXT[data.state as keyof typeof STATE_TEXT] ?? ''}</div> : null}
          </div>
        </>
      )}
    </section>
  );
}

/**
 * Ô "Gắn với (tuỳ chọn): Đơn SO-1042 ▾" (mẫu màn 6, phần nhóm W3 dùng ở "Nhóm mới"): chọn một đơn của chính khách; khách chưa được xem đơn thì ẩn.
 */
export function CustomerOrderPicker({ value, onChange, label = 'Gắn với (tuỳ chọn):' }: {
  readonly value: string | null;
  readonly onChange: (orderId: string | null, order: ConnectOrderSummary | null) => void;
  readonly label?: string;
}) {
  const [orders, setOrders] = useState<readonly ConnectOrderSummary[] | null>(null);
  useEffect(() => {
    let alive = true;
    customerCrmApi.orders().then((result) => alive && setOrders(result.state === 'ok' ? result.orders.filter((o) => !o.closed || o.id === value) : [])).catch(() => alive && setOrders([]));
    return () => {
      alive = false;
    };
  }, [value]);
  const byId = useMemo(() => new Map((orders ?? []).map((order) => [order.id, order])), [orders]);
  if (!orders || orders.length === 0) return null;
  return (
    <label className={styles.picker}>
      <span>{label}</span>
      <SearchableSelect
        style={{ flex: 1, minWidth: 0 }}
        height={30}
        searchInDropdown
        clearable={false}
        options={[{ value: '', label: 'Không gắn đơn' }, ...orders.map((order) => ({ value: order.id, label: `Đơn ${order.code} · ${order.title}` }))]}
        value={value ?? ''}
        onChange={(v) => onChange(v || null, byId.get(v) ?? null)}
      />
    </label>
  );
}

/** Cài đặt › Thông báo của khách: bật/tắt nhận thông báo chương trình khuyến mãi (phần cài đặt W2 gắn vào màn Thông báo). */
export function PromotionNotifyToggle() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [error, setError] = useState<string>();
  useEffect(() => {
    customerCrmApi.promotionPrefs().then((prefs) => setEnabled(prefs.enabled)).catch(() => setEnabled(null));
  }, []);
  if (enabled === null) return null;
  return (
    <>
      <label className={styles.toggle}>
        <input
          type="checkbox"
          checked={enabled}
          onChange={(event) => {
            const next = event.target.checked;
            setEnabled(next);
            customerCrmApi.setPromotionPrefs(next).catch((cause: unknown) => {
              setEnabled(!next);
              setError(cause instanceof Error ? cause.message : 'Không lưu được.');
            });
          }}
        />
        <Gift size={16} /> Nhận thông báo chương trình khuyến mãi
      </label>
      {error ? <div className={styles.error} role="alert">{error}</div> : null}
    </>
  );
}
