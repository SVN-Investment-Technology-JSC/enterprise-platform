'use client';

import { Popconfirm, formatDate, toast } from '@enterprise-platform/shared-ui';
import { ChevronLeft, ChevronRight, ExternalLink, Link2, MessageSquare, Send } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { MATERIAL_PROPOSAL_STAGE_LABELS, WAREHOUSE_ISSUE_REQUEST_PROPOSAL_SOURCE, WAREHOUSE_MANUAL_PROPOSAL_SOURCE, type InventoryApprovalProcedureState, type InventoryComment, type InventoryCommentTarget, type MaterialProposal, type PurchaseOrder, type StockDocument, type StockDocumentEvent } from '@enterprise-platform/contracts-inventory';
import {
  approvalTimeline,
  documentTimeline,
  type QueueItem,
  type QueueTone,
  type TimelineStep,
} from '../approval-queue.model';
import { QUEUE_KIND_LABEL, queueItemHash } from '../approval-queue.model';
import {
  approveMaterialProposal,
  approvePurchaseOrder,
  isRequisitionApproved,
  loadStockDocument,
  rejectIssueRequest,
  rejectMaterialProposal,
  rejectPurchaseOrder,
  submitMaterialProposal,
  withdrawMaterialProposal,
  withdrawPurchaseOrder,
} from '../inventory-api';
import { useCurrentUserId } from '../current-user';
import { loadInventoryComments, postInventoryComment } from '../inventory-comments.api';
import { formatDateTime, formatNumber } from '../inventory-labels';
import { useInventoryPermissions } from '../inventory-permissions';
import { proposalApprovalActions } from '../proposal-approval.model';
import { ISSUE_REQUEST_TYPES, STOCK_DOCUMENT_TYPE_LABEL, sourceDisplay } from '../stock-document.model';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { cn } from '../ui/cn';
import { Dialog, DialogBody, DialogCloseButton, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog';
import { Textarea } from '../ui/textarea';
import { useUserLabel } from '../user-names';
import { ApprovalTimeline } from './approval-timeline';
import { DocumentActionBar } from './stock-document-detail';
import { errorMessage } from './stock-document-parts';

const TONE_CLASS: Readonly<Record<QueueTone, string>> = {
  amber: 'border-amber-200 bg-amber-50 text-amber-700',
  blue: 'border-blue-200 bg-blue-50 text-blue-700',
  green: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  red: 'border-red-200 bg-red-50 text-red-700',
  slate: 'border-slate-200 bg-slate-100 text-slate-600',
};

export function QueueStatusBadge({ label, tone }: { readonly label: string; readonly tone: QueueTone }) {
  return <Badge className={cn('h-auto whitespace-nowrap border px-2 py-0.5 font-semibold', TONE_CLASS[tone])}>{label}</Badge>;
}

function Field({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="text-xs font-semibold uppercase tracking-[0.04em] text-slate-500">{label}</span>
      <span className="break-words text-sm text-slate-900">{children}</span>
    </div>
  );
}

function Section({ title, children }: { readonly title: string; readonly children: ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-2.5 rounded-xl border border-slate-200 bg-white p-4">
      <h3 className="m-0 text-sm font-bold text-slate-900">{title}</h3>
      {children}
    </section>
  );
}

/** Các trường chung của mọi loại phiếu, luôn đủ sáu ô theo một thứ tự; trường loại phiếu không có thì hiện "—". */
interface CommonInfo {
  readonly kindLabel: string;
  readonly warehouse?: string;
  readonly date?: string;
  readonly source?: string;
  readonly creator?: string;
  readonly status: ReactNode;
  /** Các trường riêng của loại phiếu, xếp tiếp sau sáu trường chung. */
  readonly extras?: readonly { readonly label: string; readonly value: ReactNode }[];
}

function InfoGrid({ info }: { readonly info: CommonInfo }) {
  const dash = (value?: string) => value || '—';
  return (
    <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-3">
      <Field label="Loại phiếu">{info.kindLabel}</Field>
      <Field label="Kho">{dash(info.warehouse)}</Field>
      <Field label="Ngày chứng từ">{dash(info.date)}</Field>
      <Field label="Nguồn">{dash(info.source)}</Field>
      <Field label="Người lập">{dash(info.creator)}</Field>
      <Field label="Trạng thái">{info.status}</Field>
      {(info.extras ?? []).map((extra) => (
        <Field key={extra.label} label={extra.label}>
          {extra.value}
        </Field>
      ))}
    </div>
  );
}

interface LineColumn {
  readonly header: string;
  readonly align?: 'right';
}

interface LineRow {
  readonly key: string;
  readonly code: string;
  readonly name: string;
  readonly quantity: number;
  readonly unit?: string;
  /** Giá trị các cột thêm, theo đúng thứ tự `extraColumns`. */
  readonly extras?: readonly ReactNode[];
}

/** Bảng dòng vật tư dùng chung cho mọi loại phiếu: viền rõ, tiêu đề đậm, số lượng và đơn vị ở hai cột riêng. */
function LinesTable({ rows, extraColumns = [] }: { readonly rows: readonly LineRow[]; readonly extraColumns?: readonly LineColumn[] }) {
  if (rows.length === 0) return <p className="m-0 text-sm text-slate-500">Chưa có dòng vật tư.</p>;
  const head = 'border-b border-slate-300 px-3 py-2 text-xs font-bold uppercase tracking-[0.04em] text-slate-700';
  return (
    <div className="overflow-x-auto rounded-lg border border-slate-300">
      <table className="w-full border-collapse text-sm" aria-label="Dòng vật tư">
        <thead className="bg-slate-100">
          <tr className="text-left">
            <th className={cn(head, 'w-10 text-right')}>#</th>
            <th className={head}>Vật tư</th>
            <th className={cn(head, 'text-right')}>Số lượng</th>
            <th className={head}>ĐVT</th>
            {extraColumns.map((column) => (
              <th key={column.header} className={cn(head, column.align === 'right' && 'text-right')}>
                {column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={row.key} className="border-b border-slate-200 last:border-0">
              <td className="px-3 py-2 text-right tabular-nums text-slate-500">{index + 1}</td>
              <td className="px-3 py-2">
                <span className="block font-semibold text-slate-900">{row.code}</span>
                <span className="block text-xs text-slate-500">{row.name}</span>
              </td>
              <td className="px-3 py-2 text-right font-semibold tabular-nums">{formatNumber(row.quantity)}</td>
              <td className="px-3 py-2">{row.unit ?? '—'}</td>
              {extraColumns.map((column, columnIndex) => (
                <td key={column.header} className={cn('px-3 py-2 text-slate-700', column.align === 'right' && 'text-right tabular-nums')}>
                  {row.extras?.[columnIndex] ?? '—'}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

interface ThreadEntry {
  readonly key: string;
  readonly actorId?: string | null;
  readonly label?: string;
  readonly at?: string | null;
  readonly text: string;
}

/** Bỏ ý kiến trùng (cùng người, cùng nội dung): ghi chú phiếu thường lặp lại ở nhật ký lập phiếu. */
function dedupeThread(entries: readonly ThreadEntry[]): ThreadEntry[] {
  const seen = new Set<string>();
  const out: ThreadEntry[] = [];
  for (const entry of entries) {
    const id = `${entry.actorId ?? entry.label ?? ''}|${entry.text.trim()}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(entry);
  }
  return out;
}

/** Chữ cái đầu của hai từ cuối trong tên, để làm ảnh đại diện chữ cái. */
function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '?';
  const pick = words.length === 1 ? [words[0]] : [words[words.length - 2], words[words.length - 1]];
  return pick.map((word) => word.charAt(0).toUpperCase()).join('');
}

/** Ý kiến và ghi chú đã có (ghi chú khi lập, ghi chú của người duyệt, lý do từ chối, ý kiến đã gửi), dạng bình luận như HRM. */
function Thread({ entries }: { readonly entries: readonly ThreadEntry[] }) {
  const userLabel = useUserLabel();
  if (entries.length === 0) return <p className="m-0 text-sm text-slate-500">Chưa có trao đổi nào.</p>;
  return (
    <ul className="m-0 flex list-none flex-col gap-3 p-0">
      {entries.map((entry) => {
        const name = entry.actorId ? userLabel(entry.actorId) : (entry.label ?? 'Ghi chú');
        return (
          <li key={entry.key} className="flex items-start gap-2.5 text-sm">
            <span aria-hidden="true" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-blue-100 text-xs font-bold text-blue-700">
              {initialsOf(name)}
            </span>
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="text-xs text-slate-500">
                <span className="text-sm font-semibold text-slate-900">{name}</span>
                {entry.at ? ` ${formatDateTime(entry.at)}` : ''}
              </span>
              <span className="whitespace-pre-wrap break-words rounded-xl bg-slate-100 px-3 py-2 text-slate-800">{entry.text}</span>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** Loại chứng từ nhận trao đổi; các loại do Quy trình quản lý chưa lưu trao đổi ở Kho nên trả `undefined`. */
function commentTargetOf(item: QueueItem | undefined): { readonly type: InventoryCommentTarget; readonly id: string } | undefined {
  const source = item?.source;
  switch (source?.kind) {
    case 'DOCUMENT':
    case 'ISSUE_REQUEST':
      // Phiếu yêu cầu xuất lưu trao đổi theo loại `issue_request` (kể cả khi đã sang trạng thái khác), mọi phiếu kho còn lại theo `stock_document`.
      return { type: ISSUE_REQUEST_TYPES.includes(source.document.docType) ? 'issue_request' : 'stock_document', id: source.document.id };
    case 'PROPOSAL':
      return { type: 'material_proposal', id: source.proposal.id };
    case 'ORDER':
      return { type: 'purchase_order', id: source.order.id };
    default:
      return undefined;
  }
}

interface ItemComments {
  /** `false` với loại chưa có nơi lưu trao đổi: ẩn ô nhập. */
  readonly supported: boolean;
  readonly entries: readonly ThreadEntry[];
  readonly send: (text: string) => Promise<void>;
}

/** Tải ý kiến đã gửi của mục đang mở và gửi ý kiến mới (hiện ngay không cần tải lại). */
function useItemComments(item: QueueItem | undefined): ItemComments {
  const target = commentTargetOf(item);
  const type = target?.type;
  const id = target?.id;
  const [comments, setComments] = useState<readonly InventoryComment[]>([]);
  useEffect(() => {
    setComments([]);
    if (!type || !id) return;
    let alive = true;
    loadInventoryComments(type, id)
      .then((loaded) => alive && setComments(loaded))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [type, id]);
  const send = async (text: string) => {
    if (!type || !id) return;
    const saved = await postInventoryComment(type, id, text);
    setComments((current) => [...current, saved]);
  };
  return {
    supported: Boolean(type),
    entries: comments.map((comment) => ({ key: `comment-${comment.id}`, actorId: comment.authorId, label: comment.authorName, at: comment.createdAt, text: comment.body })),
    send,
  };
}

/** Ô nhập trao đổi nằm cuối thẻ Trao đổi và ý kiến (như HRM): Enter gửi, Shift+Enter xuống dòng. */
function CommentComposer({ send }: { readonly send: (text: string) => Promise<void> }) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const submit = async () => {
    const body = text.trim();
    if (!body || sending) return;
    setSending(true);
    try {
      await send(body);
      setText('');
    } catch (cause) {
      toast.error(errorMessage(cause, 'Không gửi được ý kiến.'));
    } finally {
      setSending(false);
    }
  };
  return (
    <div className="flex items-end gap-2 rounded-xl border border-slate-300 bg-white p-2 focus-within:border-blue-600 focus-within:ring-2 focus-within:ring-blue-100">
      <Textarea
        aria-label="Nhập trao đổi"
        placeholder="Viết trao đổi... Enter để gửi, Shift+Enter xuống dòng"
        rows={1}
        value={text}
        disabled={sending}
        maxLength={2000}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            void submit();
          }
        }}
        className="max-h-28 min-h-0 flex-1 resize-none border-0 bg-transparent px-1 py-1 focus-visible:ring-0"
      />
      <Button type="button" size="icon-sm" aria-label="Gửi trao đổi" title="Gửi" disabled={sending || !text.trim()} onClick={() => void submit()}>
        <Send size={15} />
      </Button>
    </div>
  );
}

// ---------------------------------------------------------------- Nội dung theo loại

interface BodyParts {
  readonly info: CommonInfo;
  readonly lines: ReactNode;
  readonly steps: readonly TimelineStep[];
  readonly thread: readonly ThreadEntry[];
  readonly procedureNote?: ReactNode;
}

function useDocumentParts({ item, document }: { readonly item: QueueItem; readonly document: StockDocument }): BodyParts {
  // Nhật ký đầy đủ chỉ có khi đọc một phiếu: tải thêm, lỗi thì dùng các mốc có sẵn.
  const [events, setEvents] = useState<readonly StockDocumentEvent[] | undefined>(document.events);
  useEffect(() => {
    let alive = true;
    setEvents(document.events);
    loadStockDocument(document.id)
      .then((full) => alive && setEvents(full.events))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [document.id, document.status, document.updatedAt, document.events]);
  const userLabel = useUserLabel();
  const thread: ThreadEntry[] = [];
  if (document.note) thread.push({ key: 'note', actorId: document.createdBy, at: document.createdAt, text: document.note });
  for (const [index, event] of (events ?? []).entries()) {
    if (event.note) thread.push({ key: `event-${index}`, actorId: event.actorId, at: event.occurredAt, text: event.note });
  }
  if (document.rejectReason && !thread.some((entry) => entry.text === document.rejectReason)) {
    thread.push({ key: 'reject', actorId: document.rejectedBy, at: document.rejectedAt, label: 'Lý do từ chối', text: document.rejectReason });
  }
  return {
    info: {
      kindLabel: STOCK_DOCUMENT_TYPE_LABEL[document.docType],
      warehouse: document.targetWarehouseCode ? `${document.warehouseCode} → ${document.targetWarehouseCode}` : document.warehouseCode,
      date: formatDate(document.documentDate),
      source: sourceDisplay(document.sourceType, document.sourceId),
      creator: document.createdBy ? userLabel(document.createdBy) : undefined,
      status: <QueueStatusBadge label={item.statusLabel} tone={item.tone} />,
    },
    lines: (
      <LinesTable
        rows={document.lines.map((line) => ({
          key: line.id,
          code: line.materialCode,
          name: line.materialName,
          quantity: line.quantity,
          unit: line.unit,
          extras: [line.direction === 'IN' ? 'Nhập' : 'Xuất', line.unitCost ? formatNumber(line.unitCost) : undefined],
        }))}
        extraColumns={[{ header: 'Chiều' }, { header: 'Đơn giá', align: 'right' }]}
      />
    ),
    steps: documentTimeline(document, events),
    thread: dedupeThread(thread),
  };
}

function bodyParts(item: QueueItem, userLabel: (id: string | undefined) => string): Omit<BodyParts, 'steps'> & { steps?: readonly TimelineStep[] } {
  const source = item.source;
  const status = <QueueStatusBadge label={item.statusLabel} tone={item.tone} />;
  switch (source.kind) {
    case 'PROPOSAL': {
      const { proposal } = source;
      const pending = proposal.status === 'PENDING_APPROVAL';
      const thread: ThreadEntry[] = [];
      if (proposal.note) thread.push({ key: 'note', actorId: proposal.createdBy, at: proposal.createdAt, text: proposal.note });
      for (const [index, record] of (proposal.approval?.approvals ?? []).entries()) {
        if (record.note) thread.push({ key: `approval-${index}`, actorId: record.userId, at: record.decidedAt, text: record.note });
      }
      if (proposal.rejectNote && !thread.some((entry) => entry.text === proposal.rejectNote)) {
        thread.push({ key: 'reject', label: 'Lý do từ chối', text: proposal.rejectNote });
      }
      const extras: { label: string; value: ReactNode }[] = [];
      if (proposal.status === 'OPEN' && proposal.progress) extras.push({ label: 'Tiến độ mua hàng', value: MATERIAL_PROPOSAL_STAGE_LABELS[proposal.progress.stage] });
      if (proposal.purchases.length) extras.push({ label: 'Hồ sơ mua', value: proposal.purchases.map((purchase) => purchase.orderCode).join(', ') });
      return {
        info: {
          kindLabel: QUEUE_KIND_LABEL.PROPOSAL,
          date: formatDate(proposal.createdAt),
          source: sourceDisplay(proposal.sourceType, proposal.sourceCode),
          creator: proposal.createdBy ? userLabel(proposal.createdBy) : undefined,
          status,
          extras,
        },
        lines: (
          <LinesTable
            rows={proposal.lines.map((line) => {
              const progress = proposal.progress?.lines.find((entry) => entry.lineId === line.id);
              return {
                key: line.id,
                code: line.materialCode,
                name: line.materialName,
                quantity: line.quantity,
                unit: line.unit,
                extras: [
                  line.neededOn ? formatDate(line.neededOn) : undefined,
                  ...(proposal.progress ? [progress ? formatNumber(progress.ordered) : undefined, progress ? formatNumber(progress.received) : undefined] : []),
                ],
              };
            })}
            extraColumns={[
              { header: 'Cần trước ngày' },
              ...(proposal.progress ? [{ header: 'Đã đặt', align: 'right' as const }, { header: 'Đã nhập', align: 'right' as const }] : []),
            ]}
          />
        ),
        steps: approvalTimeline({ createdBy: proposal.createdBy, createdAt: proposal.createdAt, approval: proposal.approval, pending }),
        thread: dedupeThread(thread),
        procedureNote: proposal.approval?.procedure ? <ProcedureNote procedure={proposal.approval.procedure} pending={pending} /> : null,
      };
    }
    case 'ORDER': {
      const { order } = source;
      const pending = order.status === 'PENDING_APPROVAL';
      const thread: ThreadEntry[] = [];
      if (order.note) thread.push({ key: 'note', actorId: order.createdBy, at: order.createdAt, text: order.note });
      for (const [index, record] of (order.approval?.approvals ?? []).entries()) {
        if (record.note) thread.push({ key: `approval-${index}`, actorId: record.userId, at: record.decidedAt, text: record.note });
      }
      if (order.rejectNote && !thread.some((entry) => entry.text === order.rejectNote)) {
        thread.push({ key: 'reject', label: 'Lý do từ chối', text: order.rejectNote });
      }
      return {
        info: {
          kindLabel: QUEUE_KIND_LABEL.ORDER,
          date: formatDate(order.orderDate),
          creator: order.createdBy ? userLabel(order.createdBy) : undefined,
          status,
          extras: [
            { label: 'Nhà cung cấp', value: order.supplierName },
            { label: 'Dự kiến hàng về', value: order.expectedOn ? formatDate(order.expectedOn) : '—' },
            { label: 'Tổng tiền hàng', value: formatNumber(order.subtotal) },
          ],
        },
        lines: (
          <LinesTable
            rows={order.lines.map((line) => ({
              key: line.id,
              code: line.materialCode,
              name: line.materialName,
              quantity: line.quantity,
              unit: line.unit,
              extras: [formatNumber(line.unitPrice), formatNumber(line.quantity * line.unitPrice)],
            }))}
            extraColumns={[
              { header: 'Đơn giá', align: 'right' },
              { header: 'Thành tiền', align: 'right' },
            ]}
          />
        ),
        steps: approvalTimeline({ createdBy: order.createdBy, createdAt: order.createdAt, approval: order.approval, pending }),
        thread: dedupeThread(thread),
        procedureNote: order.approval?.procedure ? <ProcedureNote procedure={order.approval.procedure} pending={pending} /> : null,
      };
    }
    case 'PROCEDURE_PURCHASE': {
      const { receipt } = source;
      return {
        info: {
          kindLabel: QUEUE_KIND_LABEL.PROCEDURE_PURCHASE,
          date: formatDate(receipt.createdAt),
          source: `Quy trình · ${receipt.orderCode}`,
          status,
          extras: [
            { label: 'Hồ sơ cha', value: receipt.parentCode || '—' },
            { label: 'Phiếu nhập đã tạo', value: receipt.documents.map((document) => document.code).join(', ') || '—' },
          ],
        },
        lines: (
          <LinesTable
            rows={receipt.lines.map((line) => ({
              key: line.materialCode,
              code: line.materialCode,
              name: line.materialName ?? '',
              quantity: line.ordered,
              unit: line.unit,
              extras: [formatNumber(line.received)],
            }))}
            extraColumns={[{ header: 'Đã nhập', align: 'right' }]}
          />
        ),
        steps: [
          { key: 'created', label: 'Lập hồ sơ mua ở Quy trình', state: 'done', at: receipt.createdAt },
          receipt.approvalsComplete
            ? { key: 'approved', label: 'Đã qua phê duyệt ở Quy trình', state: 'done' }
            : { key: 'approving', label: 'Đang chờ duyệt ở Quy trình', state: 'current' },
          ...(receipt.approvalsComplete && receipt.status !== 'RECEIVED' ? [{ key: 'receive', label: 'Đang chờ Kho nhập hàng', state: 'current' as const }] : []),
        ],
        thread: [],
      };
    }
    case 'PROCEDURE_ISSUE': {
      const { requisition } = source;
      const approved = isRequisitionApproved(requisition);
      return {
        info: {
          kindLabel: QUEUE_KIND_LABEL.PROCEDURE_ISSUE,
          date: formatDate(requisition.startedAt),
          source: `Quy trình · ${requisition.code}`,
          status,
          extras: [
            { label: 'Thiết bị', value: requisition.assetCode ?? '—' },
            { label: 'Phiếu xuất đã tạo', value: requisition.fulfilment?.documentCodes.join(', ') || '—' },
          ],
        },
        lines: (
          <LinesTable
            rows={requisition.lines.map((line) => ({
              key: line.materialCode,
              code: line.materialCode,
              name: line.materialName ?? '',
              quantity: line.quantity,
              unit: line.unit,
            }))}
          />
        ),
        steps: [
          { key: 'created', label: 'Lập yêu cầu ở Quy trình', state: 'done', at: requisition.startedAt },
          approved
            ? { key: 'approved', label: 'Đã duyệt xong ở Quy trình, chờ Kho cấp vật tư', state: 'current' }
            : { key: 'approving', label: 'Đang chờ duyệt ở Quy trình', state: 'current' },
        ],
        thread: [],
      };
    }
    default:
      return { info: { kindLabel: QUEUE_KIND_LABEL[item.kind], status }, lines: null, thread: [] };
  }
}

function ProcedureNote({
  procedure,
  pending,
}: {
  readonly procedure: InventoryApprovalProcedureState;
  readonly pending: boolean;
}) {
  return (
    <div className="flex flex-col gap-0.5 rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-sm text-sky-900">
      <span>
        Duyệt theo quy trình
        {procedure.instanceCode ? (
          <>
            {' '}
            · hồ sơ <span className="font-mono font-semibold">{procedure.instanceCode}</span>
          </>
        ) : null}
      </span>
      {pending ? (
        <span>
          Người duyệt thực hiện ở{' '}
          <a className="font-semibold underline" href={procedureHref(procedure.instanceId)}>
            màn Quy trình
          </a>
          ; Kho tự cập nhật kết quả khi tải lại danh sách.
        </span>
      ) : null}
      {procedure.unavailable ? <span className="text-amber-700">Chưa hỏi được Quy trình; trạng thái là lần đồng bộ trước.</span> : null}
    </div>
  );
}

const procedureHref = (instanceId: string) => `/modules/procedure#workspace/${encodeURIComponent(instanceId)}`;

function DocumentSections({ item, document, comments }: { readonly item: QueueItem; readonly document: StockDocument; readonly comments: ItemComments }) {
  const parts = useDocumentParts({ item, document });
  return <Sections parts={parts} comments={comments} />;
}

function Sections({ parts, comments }: { readonly parts: BodyParts; readonly comments: ItemComments }) {
  const thread = dedupeThread([...parts.thread, ...comments.entries]);
  return (
    <div className="flex flex-col gap-3">
      <Section title="Thông tin chính">
        <InfoGrid info={parts.info} />
      </Section>
      <Section title="Vật tư">{parts.lines}</Section>
      <Section title="Người duyệt">
        {parts.procedureNote}
        <ApprovalTimeline steps={parts.steps} />
      </Section>
      <section aria-label="Trao đổi và ý kiến" className="flex flex-col gap-2.5 rounded-xl border border-slate-200 bg-white p-4">
        <h3 className="m-0 flex items-center gap-1.5 text-sm font-bold text-slate-900">
          <MessageSquare size={15} aria-hidden="true" className="text-blue-600" />
          {`Trao đổi và ý kiến (${thread.length})`}
        </h3>
        <Thread entries={thread} />
        {comments.supported ? <CommentComposer send={comments.send} /> : null}
      </section>
    </div>
  );
}

function ItemSections({ item, comments }: { readonly item: QueueItem; readonly comments: ItemComments }) {
  const userLabel = useUserLabel();
  const source = item.source;
  if (source.kind === 'DOCUMENT' || source.kind === 'ISSUE_REQUEST') return <DocumentSections item={item} document={source.document} comments={comments} />;
  const parts = bodyParts(item, userLabel);
  return <Sections parts={{ ...parts, steps: parts.steps ?? [] }} comments={comments} />;
}

// ---------------------------------------------------------------- Hành động ở chân hộp thoại

export interface QueueDetailHandlers {
  /** Sau mỗi thao tác thành công: tải lại hàng đợi (và tồn nếu phiếu đã ghi sổ). */
  readonly onChanged: (options?: { readonly stockChanged?: boolean }) => void;
  readonly onReceive: (item: QueueItem) => void;
  readonly onIssue: (item: QueueItem) => void;
  /** Mở form sửa phiếu kho ngay trong màn Cần xử lý (không chuyển trang). */
  readonly onEditDocument: (document: StockDocument) => void;
  /** Mở form sửa đơn mua ngay trong màn Cần xử lý. */
  readonly onEditOrder: (order: PurchaseOrder) => void;
  /** Mở form sửa đề xuất vật tư Bị từ chối ngay trong màn Cần xử lý. */
  readonly onEditProposal: (proposal: MaterialProposal) => void;
  /** Mở ngăn chi tiết đề xuất (tiến độ, hồ sơ mua) ngay trong màn Cần xử lý. */
  readonly onOpenProposal: (proposal: MaterialProposal) => void;
}

function ProcedureLink({ instanceId }: { readonly instanceId: string }) {
  return (
    <a
      href={procedureHref(instanceId)}
      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 text-sm font-medium text-slate-800 hover:bg-muted"
    >
      <ExternalLink size={14} aria-hidden="true" /> Duyệt ở màn Quy trình
    </a>
  );
}

function ItemActions({ item, handlers }: { readonly item: QueueItem; readonly handlers: QueueDetailHandlers }) {
  const permissions = useInventoryPermissions();
  const userId = useCurrentUserId();
  const [busy, setBusy] = useState(false);

  const run = async (task: () => Promise<string>, options?: { readonly stockChanged?: boolean }) => {
    setBusy(true);
    try {
      toast.success(await task());
      handlers.onChanged(options);
    } catch (cause) {
      toast.error(errorMessage(cause, 'Không thực hiện được thao tác.'));
    } finally {
      setBusy(false);
    }
  };

  const source = item.source;
  switch (source.kind) {
    case 'DOCUMENT': {
      const { document } = source;
      return (
        <>
          <DocumentActionBar
            document={document}
            capabilities={{
              canWriteTransactions: permissions.canWriteTransactions,
              canApproveDocuments: permissions.canApproveDocuments,
              canReverseDocuments: permissions.canReverseDocuments,
            }}
            exclude={['cancel', 'reverse']}
            onEdit={handlers.onEditDocument}
            onChanged={(changed, message) => {
              toast.success(message);
              handlers.onChanged({ stockChanged: changed.status === 'POSTED' });
            }}
          />
        </>
      );
    }
    case 'ISSUE_REQUEST': {
      const { document } = source;
      return (
        <>
          {permissions.canWriteTransactions ? (
            <Popconfirm
              title="Từ chối phiếu yêu cầu?"
              description="Người bán đọc lý do để sửa đơn."
              okText="Từ chối"
              cancelText="Quay lại"
              okType="danger"
              loading={busy}
              reasonRequired
              reasonLabel="Lý do từ chối"
              reasonPlaceholder="Nhập lý do (tối thiểu 5 ký tự)"
              onConfirm={(reason) => run(async () => (await rejectIssueRequest(document.id, reason ?? ''), `Đã từ chối ${document.code}.`))}
            >
              <Button type="button" variant="destructive" disabled={busy}>
                Từ chối
              </Button>
            </Popconfirm>
          ) : null}
          {/* Xử lý ngay trong hộp thoại như mọi phiếu kho: Chỉnh sửa (chọn lô, serial) mở form, Ghi sổ xuất kho làm tại chỗ. */}
          <DocumentActionBar
            document={document}
            capabilities={{
              canWriteTransactions: permissions.canWriteTransactions,
              canApproveDocuments: permissions.canApproveDocuments,
              canReverseDocuments: permissions.canReverseDocuments,
            }}
            exclude={['cancel', 'reverse']}
            onEdit={handlers.onEditDocument}
            onChanged={(changed, message) => {
              toast.success(message);
              handlers.onChanged({ stockChanged: changed.status === 'POSTED' });
            }}
          />
        </>
      );
    }
    case 'PROPOSAL': {
      const { proposal } = source;
      const actions = proposalApprovalActions(proposal, permissions.canWriteTransactions);
      const procedure = proposal.approval?.procedure;
      // Chỉ sửa đề xuất do Kho lập (đề xuất của đơn bán lấy dòng theo đơn) khi đang Bị từ chối, và chỉ người lập hoặc quản lý Kho.
      const canEditProposal =
        proposal.status === 'REJECTED' &&
        permissions.canWriteTransactions &&
        (proposal.sourceType === WAREHOUSE_MANUAL_PROPOSAL_SOURCE || proposal.sourceType === WAREHOUSE_ISSUE_REQUEST_PROPOSAL_SOURCE) &&
        (permissions.canManage || (Boolean(userId) && proposal.createdBy === userId));
      return (
        <>
          {procedure && proposal.status === 'PENDING_APPROVAL' ? <ProcedureLink instanceId={procedure.instanceId} /> : null}
          {actions.withdraw ? (
            <Button type="button" variant="outline" disabled={busy} onClick={() => void run(async () => (await withdrawMaterialProposal(proposal.id), `Đã thu hồi đề xuất ${proposal.code}.`))}>
              Thu hồi
            </Button>
          ) : null}
          {canEditProposal ? (
            <Button type="button" variant="outline" disabled={busy} onClick={() => handlers.onEditProposal(proposal)}>
              Chỉnh sửa
            </Button>
          ) : null}
          {actions.submit ? (
            <Button type="button" variant="outline" disabled={busy} onClick={() => void run(async () => (await submitMaterialProposal(proposal.id), `Đã gửi đề xuất ${proposal.code} đi duyệt.`))}>
              Gửi duyệt lại
            </Button>
          ) : null}
          {actions.approve ? (
            <Popconfirm
              title="Từ chối đề xuất vật tư?"
              okText="Từ chối"
              cancelText="Quay lại"
              okType="danger"
              loading={busy}
              reasonRequired
              reasonLabel="Lý do từ chối"
              reasonPlaceholder="Nhập lý do (tối thiểu 5 ký tự)"
              onConfirm={(reason) => run(async () => (await rejectMaterialProposal(proposal.id, { note: reason ?? '' }), `Đã từ chối đề xuất ${proposal.code}.`))}
            >
              <Button type="button" variant="destructive" disabled={busy}>
                Từ chối
              </Button>
            </Popconfirm>
          ) : null}
          {/* Ngăn chi tiết chỉ còn khi đề xuất đã duyệt: ở đó có việc thật (gắn hồ sơ mua, tạo đơn mua); các trạng thái khác đã đủ thông tin ngay trong hộp thoại này. */}
          {proposal.status === 'OPEN' ? (
            <Button type="button" variant="outline" disabled={busy} onClick={() => handlers.onOpenProposal(proposal)}>
              Xử lý mua hàng
            </Button>
          ) : null}
          {/* Duyệt không hỏi lại, giống phiếu kho và đơn mua: người duyệt đã mở đủ chi tiết ở hộp thoại này. */}
          {actions.approve ? (
            <Button
              type="button"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const result = await approveMaterialProposal(proposal.id);
                  return result.status === 'OPEN' ? `Đã duyệt đề xuất ${proposal.code}.` : `Đã ghi nhận bản duyệt của bạn cho ${proposal.code}; còn chờ người duyệt khác.`;
                })
              }
            >
              Duyệt
            </Button>
          ) : null}
        </>
      );
    }
    case 'ORDER': {
      const { order } = source;
      const approval = order.approval;
      const pending = order.status === 'PENDING_APPROVAL';
      const canEditOrder = (permissions.canWriteTransactions || permissions.canManage) && (order.status === 'DRAFT' || order.status === 'REJECTED');
      return (
        <>
          {approval?.procedure && pending ? <ProcedureLink instanceId={approval.procedure.instanceId} /> : null}
          {pending && approval?.canWithdraw ? (
            <Button type="button" variant="outline" disabled={busy} onClick={() => void run(async () => (await withdrawPurchaseOrder(order.id), `Đã thu hồi đơn mua ${order.code} về Nháp.`))}>
              Thu hồi
            </Button>
          ) : null}
          {pending && approval?.canApprove ? (
            <Popconfirm
              title="Từ chối đơn mua?"
              okText="Từ chối"
              cancelText="Quay lại"
              okType="danger"
              loading={busy}
              reasonRequired
              reasonLabel="Lý do từ chối"
              reasonPlaceholder="Nhập lý do (tối thiểu 5 ký tự)"
              onConfirm={(reason) => run(async () => (await rejectPurchaseOrder(order.id, { note: reason ?? '' }), `Đã từ chối đơn mua ${order.code}.`))}
            >
              <Button type="button" variant="destructive" disabled={busy}>
                Từ chối
              </Button>
            </Popconfirm>
          ) : null}
          {canEditOrder ? (
            <Button type="button" variant="outline" disabled={busy} onClick={() => handlers.onEditOrder(order)}>
              Chỉnh sửa
            </Button>
          ) : null}
          {pending && approval?.canApprove ? (
            <Button
              type="button"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const result = await approvePurchaseOrder(order.id);
                  return result.status === 'APPROVED' ? `Đã duyệt đơn mua ${order.code}.` : `Đã ghi nhận bản duyệt của bạn cho ${order.code}; còn chờ người duyệt khác.`;
                })
              }
            >
              Duyệt
            </Button>
          ) : null}
        </>
      );
    }
    case 'PROCEDURE_PURCHASE': {
      const { receipt } = source;
      return (
        <>
          <ProcedureLink instanceId={receipt.instanceId} />
          {permissions.canWriteTransactions && receipt.status !== 'RECEIVED' ? (
            <Button type="button" disabled={!receipt.approvalsComplete} onClick={() => handlers.onReceive(item)}>
              Nhập kho
            </Button>
          ) : null}
        </>
      );
    }
    case 'PROCEDURE_ISSUE': {
      const { requisition } = source;
      return (
        <>
          <ProcedureLink instanceId={requisition.id} />
          {permissions.canWriteTransactions ? (
            <Button type="button" disabled={!isRequisitionApproved(requisition)} onClick={() => handlers.onIssue(item)}>
              Cấp vật tư
            </Button>
          ) : null}
        </>
      );
    }
    default:
      return null;
  }
}

// ---------------------------------------------------------------- Hộp thoại

/** Chân hộp thoại: hàng nút xử lý theo loại và quyền (ô nhập trao đổi nằm trong thẻ Trao đổi và ý kiến). */
function QueueFooter({ item, handlers }: { readonly item: QueueItem; readonly handlers: QueueDetailHandlers }) {
  return (
    <DialogFooter className="flex-col items-stretch gap-2.5">
      <div className="flex min-h-8 flex-wrap items-center justify-end gap-2">
        <ItemActions item={item} handlers={handlers} />
      </div>
    </DialogFooter>
  );
}

/**
 * Hộp thoại chi tiết một mục của hàng đợi, theo mẫu hộp thoại duyệt đơn của HRM: khung cố định kích thước (đầu, chân đứng yên,
 * chỉ phần giữa cuộn, về đầu khi đổi mục); đầu có nút lùi/tiến "n / tổng" và nút sao chép liên kết; giữa là Thông tin chính,
 * Vật tư, Người duyệt, Trao đổi và ý kiến (có ô nhập ở cuối thẻ); chân là các nút xử lý theo loại và quyền.
 */
export function ApprovalQueueDetailModal({
  items,
  index,
  onIndexChange,
  onClose,
  handlers,
}: {
  readonly items: readonly QueueItem[];
  readonly index: number;
  readonly onIndexChange: (next: number) => void;
  readonly onClose: () => void;
  readonly handlers: QueueDetailHandlers;
}) {
  const item = items[index];
  const total = items.length;
  const hasPrev = index > 0;
  const hasNext = index < total - 1;
  const scrollTopRef = useRef<HTMLDivElement>(null);
  const itemKey = item?.key;
  // Đổi mục thì cuộn phần giữa về đầu để không giữ vị trí cuộn của phiếu trước.
  useEffect(() => {
    const scroller = scrollTopRef.current?.parentElement;
    if (scroller) scroller.scrollTop = 0;
  }, [itemKey]);
  // Phím mũi tên trái/phải đổi mục khi không đang gõ hoặc chọn trong ô nhập. Nghe ở giai đoạn capture để không bị thành phần con chặn.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const target = event.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName;
        const role = target.getAttribute('role');
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable || role === 'combobox' || role === 'listbox' || role === 'textbox') return;
      }
      if (event.key === 'ArrowLeft' && hasPrev) {
        event.preventDefault();
        onIndexChange(index - 1);
      } else if (event.key === 'ArrowRight' && hasNext) {
        event.preventDefault();
        onIndexChange(index + 1);
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [hasPrev, hasNext, index, onIndexChange]);

  const comments = useItemComments(item);
  if (!item) return null;

  const copyLink = async () => {
    const url = `${window.location.origin}${window.location.pathname}${window.location.search}${queueItemHash(item)}`;
    try {
      await navigator.clipboard.writeText(url);
      toast.success('Đã sao chép liên kết.');
    } catch {
      toast.error('Không sao chép được. Hãy sao chép liên kết từ thanh địa chỉ.');
    }
  };

  return (
    <Dialog onEscape={onClose}>
      <DialogContent className="h-[min(780px,calc(100dvh-4rem))] w-[calc(100%-2rem)] max-w-[760px]" aria-label={`${QUEUE_KIND_LABEL[item.kind]} ${item.code}`}>
        <DialogHeader>
          <div className="flex shrink-0 items-center gap-1">
            <Button type="button" variant="ghost" size="icon-sm" aria-label="Mục trước" title="Mục trước (phím mũi tên trái)" disabled={!hasPrev} onClick={() => onIndexChange(index - 1)}>
              <ChevronLeft size={18} />
            </Button>
            <span className="min-w-[3.5rem] text-center text-sm font-semibold tabular-nums text-slate-700" aria-live="polite">
              {index + 1} / {total}
            </span>
            <Button type="button" variant="ghost" size="icon-sm" aria-label="Mục sau" title="Mục sau (phím mũi tên phải)" disabled={!hasNext} onClick={() => onIndexChange(index + 1)}>
              <ChevronRight size={18} />
            </Button>
          </div>
          <DialogTitle className="min-w-0 flex-1">
            <span className="flex min-w-0 items-center gap-2.5">
              <span className="truncate">
                {QUEUE_KIND_LABEL[item.kind]} {item.code}
              </span>
              <QueueStatusBadge label={item.statusLabel} tone={item.tone} />
            </span>
          </DialogTitle>
          <div className="flex shrink-0 items-center gap-1">
            <Button type="button" variant="outline" size="icon-sm" aria-label="Sao chép liên kết" title="Sao chép liên kết tới mục này" onClick={() => void copyLink()}>
              <Link2 size={15} />
            </Button>
            <DialogCloseButton onClick={onClose} />
          </div>
        </DialogHeader>
        <DialogBody className="bg-slate-50">
          <div ref={scrollTopRef} aria-hidden="true" />
          <ItemSections key={item.key} item={item} comments={comments} />
        </DialogBody>
        <QueueFooter key={item.key} item={item} handlers={handlers} />
      </DialogContent>
    </Dialog>
  );
}
