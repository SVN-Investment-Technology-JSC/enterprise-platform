'use client';

import { formatDayMonth, formatVndShort, type ConnectCrmDashboard, type ConnectWorkspaceProjectOption } from '@enterprise-platform/contracts-connect';
import { CRM_PORTAL_ORDER_STAGES, CRM_PORTAL_STAGE_SHORT_LABELS, type CrmConnectDashboardOrder, type CrmPortalOrderStage } from '@enterprise-platform/contracts-integration';
import { DataGrid, SearchableSelect, type DataGridColumn } from '@enterprise-platform/shared-ui';
import { AlertTriangle, Check, Clock, MessageSquare, Package, Pin } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { erpCardApi, staffCrmApi } from './crm-api';
import styles from './crm-staff.module.css';
import { Dialog } from './ui-parts';
import ui from './ui.module.css';

type DebtFilter = 'all' | 'open' | 'clear';

/** "412 triệu", "1,2 tỷ" (đầu bảng màn 28). */
export function formatMillions(amount: number): string {
  if (Math.abs(amount) >= 1_000_000_000) return `${String(Math.round((amount / 1_000_000_000) * 10) / 10).replace('.', ',')} tỷ`;
  return `${Math.round(amount / 1_000_000)} triệu`;
}

/** Cột "Giai đoạn": như mẫu "Sản xuất · TRỄ", "Chờ ký HĐ". */
export function stageText(order: Pick<CrmConnectDashboardOrder, 'stage' | 'late' | 'closed'>): string {
  const label = CRM_PORTAL_STAGE_SHORT_LABELS[order.stage];
  return order.late && !order.closed ? `${label} · TRỄ` : label;
}

/** Cột "Hạn giao": "10/12 ✔" đã giao, "28/12 (+2)" trễ (đỏ), "—" chưa có. */
export function dueText(order: Pick<CrmConnectDashboardOrder, 'deliveredAt' | 'expectedDeliveryDate' | 'nextDeliveryDate' | 'delay' | 'late' | 'lateDays' | 'closed'>): { text: string; late: boolean } {
  if (order.deliveredAt) return { text: `${formatDayMonth(order.deliveredAt)} ✔`, late: false };
  const date = order.delay?.revisedDate ?? order.nextDeliveryDate ?? order.expectedDeliveryDate;
  if (!date) return { text: '—', late: false };
  const late = order.late && !order.closed;
  return { text: `${formatDayMonth(date)}${late && order.lateDays > 0 ? ` (+${order.lateDays})` : ''}`, late };
}

function activityTime(at: string | null): string {
  if (!at) return '';
  const date = new Date(at);
  const today = new Date();
  if (date.toDateString() === today.toDateString()) return date.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
  const yesterday = new Date(today.getTime() - 86_400_000);
  if (date.toDateString() === yesterday.toDateString()) return 'Hôm qua:';
  return formatDayMonth(at);
}

function Bar({ percent, tone }: { readonly percent: number; readonly tone: string }) {
  return (
    <div className={styles.bar} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
      <div className={`${styles.fill} ${styles[`fill_${tone}`] ?? ''}`} style={{ width: `${Math.min(100, Math.max(0, percent))}%` }} />
    </div>
  );
}

/** Hộp "Báo khách trễ hạn" (lý do, ngày giao mới) và "Gắn dự án" (tiến độ dự án Workspace tính vào % tiến độ đơn). */
function NoticeDialog({ order, crmCustomerId, onClose, onSaved }: { readonly order: CrmConnectDashboardOrder; readonly crmCustomerId: string; readonly onClose: () => void; readonly onSaved: () => void }) {
  const [reason, setReason] = useState(order.delay?.reason ?? '');
  const [revisedDate, setRevisedDate] = useState(order.delay?.revisedDate ?? '');
  const [projectId, setProjectId] = useState(order.projectId ?? '');
  const [projects, setProjects] = useState<ConnectWorkspaceProjectOption[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    void staffCrmApi.projects(crmCustomerId).then(setProjects).catch(() => setProjects([]));
  }, [crmCustomerId]);
  const save = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await staffCrmApi.saveNotice(order.id, { reason: reason.trim() || null, revisedDate: revisedDate || null, projectId: projectId || null });
      onSaved();
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không lưu được.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog label={`Thông báo cho khách · ${order.code}`} onClose={onClose}>
      <div className={ui.stack}>
        <label className={ui.field}>
          <span className={ui.label}>Lý do trễ (khách thấy)</span>
          <textarea className={ui.input} rows={2} maxLength={500} value={reason} placeholder="VD: chờ phôi thép nhập về" onChange={(event) => setReason(event.target.value)} />
        </label>
        <label className={ui.field}>
          <span className={ui.label}>Ngày giao mới dự kiến</span>
          <input className={ui.input} type="date" value={revisedDate} onChange={(event) => setRevisedDate(event.target.value)} />
        </label>
        <label className={ui.field}>
          <span className={ui.label}>Dự án liên quan (tiến độ dự án tính vào % tiến độ đơn)</span>
          <SearchableSelect
            options={[{ value: '', label: 'Không gắn dự án' }, ...projects.map((project) => ({ value: project.id, label: `${project.name}${project.progressPercent !== null ? ` · ${project.progressPercent}%` : ''}` }))]}
            value={projectId}
            placeholder="Không gắn dự án"
            clearable={false}
            searchInDropdown
            onChange={(v) => setProjectId(v)}
          />
        </label>
        {error ? <p className={ui.err} role="alert">{error}</p> : null}
        <button type="button" className={`${ui.btn} ${ui.primary}`} disabled={busy} onClick={() => void save()}>{busy ? 'Đang lưu…' : 'Lưu và báo khách'}</button>
      </div>
    </Dialog>
  );
}

/** Ô "chi tiết" của một đơn khi bấm dòng: tóm tắt + mở chat riêng của đơn, báo trễ, gửi thẻ đơn cho khách, mở trong CRM. */
function OrderPanel({ order, board, crmCustomerId, onOpenConversation, onNotice, onClose }: {
  readonly order: CrmConnectDashboardOrder;
  readonly board: ConnectCrmDashboard;
  readonly crmCustomerId: string;
  readonly onOpenConversation: (conversationId: string) => void;
  readonly onNotice: () => void;
  readonly onClose: () => void;
}) {
  const [error, setError] = useState<string>();
  const [sent, setSent] = useState(false);
  const chat = board.orderChats[order.id];
  const due = dueText(order);
  return (
    <Dialog label={`${order.code} · ${order.title}`} onClose={onClose}>
      <div className={ui.stack}>
        <span><span className={`${styles.tag} ${styles[`tag_${order.tone}`] ?? ''}`}>{stageText(order)}</span> {order.statusLabel}</span>
        <Bar percent={order.progressPercent} tone={order.tone} />
        <span className={styles.small}>{order.summaryLine}</span>
        <div className={styles.kv}><span>Hợp đồng</span><span>{order.contract ? <>{order.contract.code} {order.contract.signed ? <Check size={12} aria-hidden="true" /> : <Clock size={12} aria-hidden="true" />}</> : '—'}</span></div>
        <div className={styles.kv}><span>Giá trị</span><span>{formatVndShort(order.totalAmount)}</span></div>
        <div className={styles.kv}><span>Hạn giao</span><span className={due.late ? styles.late : undefined}>{due.text}</span></div>
        <div className={styles.kv}><span>Công nợ</span><span>{order.outstanding ? formatVndShort(order.outstanding) : '0'}</span></div>
        <div className={styles.kv}><span>Phụ trách</span><span>{order.ownerName ?? '—'}</span></div>
        {order.delay?.reason ? <div className={styles.kv}><span>Lý do trễ</span><span>{order.delay.reason}</span></div> : null}
        {error ? <p className={ui.err} role="alert">{error}</p> : null}
        {sent ? <p className={`${ui.small} ${ui.okText}`} role="status">Đã gửi thẻ đơn cho khách.</p> : null}
        <div className={styles.buttons}>
          <button
            type="button"
            className={`${ui.btn} ${ui.sm} ${ui.primary}`}
            onClick={() => {
              if (chat?.conversationId) return onOpenConversation(chat.conversationId);
              void staffCrmApi.orderChat(order.id, crmCustomerId).then((result) => onOpenConversation(result.conversationId)).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không mở được chat của đơn.'));
            }}
          >
            <MessageSquare size={14} aria-hidden="true" /> Chat riêng của đơn{chat?.unread ? ` (${chat.unread})` : ''}
          </button>
          {board.mainConversationId ? (
            <button type="button" className={`${ui.btn} ${ui.sm}`} onClick={() => void erpCardApi('staff').send(board.mainConversationId as string, { source: 'crm.order', recordId: order.id }).then(() => setSent(true)).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không gửi được.'))}>
              <Package size={14} aria-hidden="true" /> Gửi thẻ đơn cho khách
            </button>
          ) : null}
          <button type="button" className={`${ui.btn} ${ui.sm}`} onClick={onNotice}>Báo khách trễ hạn / gắn dự án</button>
          <a className={ui.link} href={`/modules/crm#orders/${encodeURIComponent(order.id)}`}>Mở trong CRM</a>
        </div>
      </div>
    </Dialog>
  );
}

/**
 * Web nhân viên: BẢNG ĐIỀU KHIỂN ĐA ĐƠN của một khách (mẫu màn 28). Đầu bảng "Cty Minh Phát (KH0123) · 5 đơn · Tổng giá trị 412 triệu · Công nợ: 84tr ·
 * Chat 💬", bảng Mã đơn / Nội dung / Hợp đồng / Giá trị / Giai đoạn / Tiến độ / Hạn giao / Công nợ / Phụ trách (sắp xếp, kéo đổi bề ngang, tự xuống dòng),
 * ba ô Cảnh báo · Việc cần làm hôm nay · Hoạt động gần đây, bộ lọc giai đoạn · trễ hạn · công nợ · người phụ trách, xem dạng Kanban theo giai đoạn.
 * Dữ liệu theo quyền và phạm vi Bán hàng của chính nhân viên (máy chủ chuyển tiếp thẻ đăng nhập).
 */
export function CrmCustomerDashboard({ crmCustomerId, initialOrderId = null, onOpenConversation }: {
  readonly crmCustomerId: string;
  readonly initialOrderId?: string | null;
  /** Mở một hội thoại khách (kênh chính, chat riêng của đơn). */
  readonly onOpenConversation: (conversationId: string) => void;
}) {
  const [board, setBoard] = useState<ConnectCrmDashboard>();
  const [error, setError] = useState<string>();
  const [stage, setStage] = useState<CrmPortalOrderStage | ''>('');
  const [lateOnly, setLateOnly] = useState(false);
  const [debt, setDebt] = useState<DebtFilter>('all');
  const [owner, setOwner] = useState('');
  const [view, setView] = useState<'table' | 'kanban'>('table');
  const [selected, setSelected] = useState<string | null>(initialOrderId);
  const [noticeFor, setNoticeFor] = useState<CrmConnectDashboardOrder | null>(null);

  const load = useCallback(() => staffCrmApi.dashboard(crmCustomerId).then((value) => { setBoard(value); setError(undefined); }).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không tải được bảng đơn hàng.')), [crmCustomerId]);
  useEffect(() => void load(), [load]);

  const orders = useMemo(() => (board?.orders ?? []).filter((order) => {
    if (stage && order.stage !== stage) return false;
    if (lateOnly && !(order.late && !order.closed)) return false;
    if (debt === 'open' && !(order.outstanding && order.outstanding > 0)) return false;
    if (debt === 'clear' && order.outstanding && order.outstanding > 0) return false;
    if (owner && order.ownerUserId !== owner) return false;
    return true;
  }), [board, stage, lateOnly, debt, owner]);

  const columns = useMemo<DataGridColumn<CrmConnectDashboardOrder>[]>(() => [
    {
      key: 'code', title: 'Mã đơn', width: 110, sortValue: (o) => o.code,
      render: (o) => (
        <>
          <b>{o.code}</b>
          {board?.orderChats[o.id]?.unread ? <span className={`${ui.badge}`} style={{ marginLeft: 6 }} title="Tin khách chưa đọc ở chat của đơn">{board.orderChats[o.id].unread}</span> : null}
        </>
      ),
    },
    { key: 'title', title: 'Nội dung', width: 180, sortValue: (o) => o.title, render: (o) => o.title },
    { key: 'contract', title: 'Hợp đồng', width: 110, sortValue: (o) => o.contract?.code ?? '', render: (o) => (o.contract ? <>{o.contract.code} {o.contract.signed ? <Check size={12} aria-hidden="true" /> : <Clock size={12} aria-hidden="true" />}</> : '—') },
    { key: 'value', title: 'Giá trị', width: 80, align: 'right', sortValue: (o) => o.totalAmount, render: (o) => formatVndShort(o.totalAmount) },
    { key: 'stage', title: 'Giai đoạn', width: 120, sortValue: (o) => CRM_PORTAL_ORDER_STAGES.indexOf(o.stage), render: (o) => <span className={`${styles.tag} ${styles[`tag_${o.tone}`] ?? ''}`}>{stageText(o)}</span> },
    { key: 'progress', title: 'Tiến độ', width: 130, sortValue: (o) => o.progressPercent, render: (o) => <><Bar percent={o.progressPercent} tone={o.tone} />{o.progressPercent}%</> },
    {
      key: 'due', title: 'Hạn giao', width: 90, sortValue: (o) => o.delay?.revisedDate ?? o.nextDeliveryDate ?? o.expectedDeliveryDate ?? '',
      render: (o) => { const due = dueText(o); return due.late ? <b className={styles.late}>{due.text}</b> : due.text; },
    },
    { key: 'debt', title: 'Công nợ', width: 80, align: 'right', sortValue: (o) => o.outstanding ?? 0, render: (o) => (o.outstanding ? formatVndShort(o.outstanding) : '0') },
    { key: 'owner', title: 'Phụ trách', width: 100, sortValue: (o) => o.ownerName ?? '', render: (o) => o.ownerName ?? '—' },
  ], [board]);

  if (error && !board) return <div className={ui.empty}><span className={ui.err} role="alert">{error}</span></div>;
  if (!board) return <div className={ui.empty}>Đang tải…</div>;
  const selectedOrder = board.orders.find((order) => order.id === selected) ?? null;
  const stages = CRM_PORTAL_ORDER_STAGES.filter((key) => board.orders.some((order) => order.stage === key));

  return (
    <div className={styles.board}>
      <div className={styles.boardTop}>
        <span>{board.customer.name} ({board.customer.code}) · {board.orderCount} đơn · Tổng giá trị {formatMillions(board.totalValue)}</span>
        <span>
          {board.receivableBalance !== null ? `Công nợ: ${formatVndShort(board.receivableBalance)} · ` : ''}
          {board.mainConversationId ? <button type="button" onClick={() => onOpenConversation(board.mainConversationId as string)}><MessageSquare size={13} aria-hidden="true" /> Chat</button> : <span><MessageSquare size={13} aria-hidden="true" /> Chat</span>}
        </span>
      </div>
      <div className={styles.boardBody}>
        <div className={styles.filters}>
          <SearchableSelect
            options={[{ value: '', label: 'Mọi giai đoạn' }, ...CRM_PORTAL_ORDER_STAGES.map((key) => ({ value: key, label: CRM_PORTAL_STAGE_SHORT_LABELS[key] }))]}
            value={stage}
            clearable={false}
            searchInDropdown
            hideDropdownSearch
            onChange={(v) => setStage(v as CrmPortalOrderStage | '')}
          />
          <label className={styles.check}><input type="checkbox" checked={lateOnly} onChange={(event) => setLateOnly(event.target.checked)} /> Trễ hạn</label>
          <SearchableSelect
            options={[{ value: 'all', label: 'Công nợ: tất cả' }, { value: 'open', label: 'Còn công nợ' }, { value: 'clear', label: 'Hết công nợ' }]}
            value={debt}
            clearable={false}
            searchInDropdown
            hideDropdownSearch
            onChange={(v) => setDebt(v as DebtFilter)}
          />
          <SearchableSelect
            options={[{ value: '', label: 'Mọi người phụ trách' }, ...board.people.map((person) => ({ value: person.userId, label: person.name }))]}
            value={owner}
            clearable={false}
            searchInDropdown
            onChange={(v) => setOwner(v)}
          />
          <span className={styles.view} role="group" aria-label="Kiểu xem">
            <button type="button" aria-pressed={view === 'table'} onClick={() => setView('table')}>Bảng</button>
            <button type="button" aria-pressed={view === 'kanban'} onClick={() => setView('kanban')}>Kanban</button>
          </span>
        </div>
        {view === 'table' ? (
          <DataGrid columns={columns} rows={orders} rowKey={(o) => o.id} empty="Không có đơn nào khớp bộ lọc." onRowClick={(o) => setSelected(o.id)} />
        ) : (
          <div className={styles.kanban}>
            {(stages.length > 0 ? stages : (['in_progress'] as CrmPortalOrderStage[])).map((key) => {
              const items = orders.filter((order) => order.stage === key);
              return (
                <div key={key} className={styles.column} aria-label={CRM_PORTAL_STAGE_SHORT_LABELS[key]}>
                  <div className={styles.columnHead}><span>{CRM_PORTAL_STAGE_SHORT_LABELS[key]}</span><span>{items.length}</span></div>
                  {items.map((order) => (
                    <button key={order.id} type="button" className={styles.kcard} onClick={() => setSelected(order.id)}>
                      <b>{order.code}</b> · {order.title}
                      <Bar percent={order.progressPercent} tone={order.tone} />
                      <span className={styles.small}>{order.progressPercent}% · {dueText(order).text} · {order.ownerName ?? '—'}</span>
                    </button>
                  ))}
                </div>
              );
            })}
          </div>
        )}
        <div className={styles.boxes}>
          <div className={`${styles.box} ${styles.alertBox}`}>
            <b><AlertTriangle size={14} aria-hidden="true" /> Cảnh báo ({board.alerts.length})</b>
            <ul>{board.alerts.map((alert, index) => <li key={index}><button type="button" onClick={() => alert.orderId && setSelected(alert.orderId)}>• {alert.text}</button></li>)}</ul>
          </div>
          <div className={`${styles.box} ${styles.todoBox}`}>
            <b><Pin size={14} aria-hidden="true" /> Việc cần làm hôm nay</b>
            <ul>{board.todos.map((todo, index) => <li key={index}><button type="button" onClick={() => todo.orderId && setSelected(todo.orderId)}>• {todo.text}</button></li>)}</ul>
          </div>
          <div className={styles.box}>
            <b><Clock size={14} aria-hidden="true" /> Hoạt động gần đây</b>
            <ul>{board.activity.map((item, index) => <li key={index}>{activityTime(item.at)} {item.text}</li>)}</ul>
          </div>
        </div>
        <p className={styles.hint}>Bấm vào dòng đơn → mở chi tiết + chat riêng của đơn. Bộ lọc: giai đoạn · trễ hạn · công nợ · người phụ trách. Có thể xem dạng Kanban theo giai đoạn.</p>
      </div>
      {selectedOrder ? (
        <OrderPanel order={selectedOrder} board={board} crmCustomerId={crmCustomerId} onOpenConversation={onOpenConversation} onNotice={() => setNoticeFor(selectedOrder)} onClose={() => setSelected(null)} />
      ) : null}
      {noticeFor ? <NoticeDialog order={noticeFor} crmCustomerId={crmCustomerId} onClose={() => setNoticeFor(null)} onSaved={() => void load()} /> : null}
    </div>
  );
}

/** Bảng điều khiển trong hộp thoại rộng (mở từ "Hồ sơ ERP" hoặc `/customers?crm=<id>`). */
export function CrmDashboardDialog({ crmCustomerId, initialOrderId, onClose, onOpenConversation }: { readonly crmCustomerId: string; readonly initialOrderId?: string | null; readonly onClose: () => void; readonly onOpenConversation: (conversationId: string) => void }) {
  return (
    <Dialog label="Bảng điều khiển đơn hàng của khách" wide onClose={onClose}>
      <CrmCustomerDashboard crmCustomerId={crmCustomerId} initialOrderId={initialOrderId} onOpenConversation={(id) => { onClose(); onOpenConversation(id); }} />
    </Dialog>
  );
}
