'use client';

import {
  STOCK_DOCUMENT_EVENT_LABELS,
  type StockDocument,
  type StockDocumentEvent,
  type StockDocumentLine,
} from '@enterprise-platform/contracts-inventory';
import { Popconfirm, formatDate, toast } from '@enterprise-platform/shared-ui';
import { useEffect, useState } from 'react';
import { Button } from '../ui/button';
import { DataTable, type DataColumn } from '../ui/data-table';
import { DialogCloseButton } from '../ui/dialog';
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '../ui/sheet';
import {
  approveStockDocument,
  cancelStockDocument,
  loadStockDocument,
  postStockDocument,
  rejectStockDocument,
  reverseStockDocument,
  submitStockDocument,
  withdrawStockDocument,
} from '../inventory-api';
import { formatDateTime, formatNumber } from '../inventory-labels';
import {
  STOCK_DOCUMENT_ACTION_LABEL,
  STOCK_DOCUMENT_TYPE_LABEL,
  availableDocumentActions,
  sourceTypeLabel,
  type StockDocumentAction,
  type StockDocumentCapabilities,
} from '../stock-document.model';
import {
  DocumentStatusBadge,
  RejectReasonDialog,
  errorMessage,
} from './stock-document-parts';
import { useCurrentUserId } from '../current-user';
import { useInventoryPermissions } from '../inventory-permissions';
import { useUserLabel } from '../user-names';
import { QuantityText, unitColumn } from './movement-cells';

/** Chạy một thao tác trạng thái trên server; trả chứng từ mới và câu thông báo. */
export async function runDocumentAction(
  action: Exclude<StockDocumentAction, 'edit' | 'reject'>,
  document: StockDocument,
): Promise<{ document: StockDocument; message: string }> {
  switch (action) {
    case 'submit':
      return {
        document: await submitStockDocument(document.id),
        message: `Đã gửi duyệt ${document.code}.`,
      };
    case 'withdraw':
      return {
        document: await withdrawStockDocument(document.id),
        message: `Đã thu hồi ${document.code} về Nháp.`,
      };
    case 'approve':
      return {
        document: await approveStockDocument(document.id),
        message: `Đã duyệt và ghi sổ ${document.code}.`,
      };
    case 'post':
      return {
        document: (await postStockDocument(document.id)).document,
        message: `Đã ghi sổ ${document.code}.`,
      };
    case 'cancel':
      return {
        document: await cancelStockDocument(document.id),
        message: `Đã huỷ ${document.code}.`,
      };
    case 'reverse': {
      const reversed = (await reverseStockDocument(document.id)).document;
      return {
        document: reversed,
        message: `Đã tạo và ghi sổ chứng từ đảo ${reversed.code} cho ${document.code}.`,
      };
    }
  }
}

const CONFIRM: Partial<
  Record<StockDocumentAction, { title: string; description: string }>
> = {
  withdraw: {
    title: 'Thu hồi chứng từ?',
    description: 'Chứng từ về Nháp để bạn sửa rồi gửi duyệt lại. Chưa ai duyệt nên không có bản duyệt nào bị bỏ, và tồn kho không đổi.',
  },
  post: {
    title: 'Ghi sổ chứng từ?',
    description:
      'Tồn kho thay đổi ngay; chứng từ đã ghi sổ không sửa được, sai thì tạo chứng từ đảo.',
  },
  cancel: {
    title: 'Huỷ chứng từ?',
    description: 'Chứng từ chuyển sang Đã huỷ và không dùng lại được.',
  },
  reverse: {
    title: 'Tạo chứng từ đảo?',
    description:
      'Hệ thống tạo chứng từ ngược chiều tham chiếu chứng từ này và ghi sổ ngay; chứng từ gốc giữ nguyên.',
  },
};

/** Nút thao tác của một chứng từ theo trạng thái và quyền; lỗi server hiện nguyên văn. */
export function DocumentActionBar({
  document,
  capabilities,
  exclude = [],
  onEdit,
  onChanged,
}: {
  document: StockDocument;
  capabilities: StockDocumentCapabilities;
  exclude?: readonly StockDocumentAction[];
  onEdit?: (document: StockDocument) => void;
  onChanged: (document: StockDocument, message: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [rejecting, setRejecting] = useState(false);
  const userId = useCurrentUserId();
  const { canManage } = useInventoryPermissions();
  const actions = availableDocumentActions(document, { userId, canManage, ...capabilities }).filter(
    (action) => !exclude.includes(action) && (action !== 'edit' || onEdit),
  );

  const run = async (
    action: Exclude<StockDocumentAction, 'edit' | 'reject'>,
  ) => {
    setBusy(true);
    setError(undefined);
    try {
      const result = await runDocumentAction(action, document);
      onChanged(result.document, result.message);
    } catch (cause) {
      toast.error(errorMessage(cause, 'Không thực hiện được thao tác.'));
    } finally {
      setBusy(false);
    }
  };

  const reject = async (reason: string) => {
    setBusy(true);
    setError(undefined);
    try {
      const rejected = await rejectStockDocument(document.id, reason);
      setRejecting(false);
      onChanged(rejected, `Đã từ chối ${document.code}.`);
    } catch (cause) {
      toast.error(errorMessage(cause, 'Không từ chối được chứng từ.'));
    } finally {
      setBusy(false);
    }
  };

  if (actions.length === 0 && !error) return null;
  return (
    <div className="flex flex-col items-end">
      <div className="flex flex-wrap items-center gap-2">
        {actions.map((action) => {
          // Phiếu APPROVED chưa ghi nhận là phiếu cũ (duyệt trước khi hệ thống tự ghi nhận): nút gọn, không gọi là bước ghi sổ.
          const legacyPost = action === 'post' && document.status === 'APPROVED';
          const label = legacyPost ? 'Ghi nhận biến động' : STOCK_DOCUMENT_ACTION_LABEL[action];
          const primary =
            action === 'post' || action === 'approve' || action === 'submit';
          const variant =
            action === 'reject' || action === 'cancel'
              ? 'destructive'
              : primary
                ? 'default'
                : 'outline';
          if (action === 'edit') {
            return (
              <Button
                key={action}
                type="button"
                variant={variant}
                disabled={busy}
                onClick={() => onEdit?.(document)}
              >
                {label}
              </Button>
            );
          }
          if (action === 'reject') {
            return (
              <Button
                key={action}
                type="button"
                variant={variant}
                disabled={busy}
                onClick={() => setRejecting(true)}
              >
                {label}
              </Button>
            );
          }
          const confirm = legacyPost
            ? {
                title: 'Ghi nhận biến động kho?',
                description: 'Phiếu duyệt trước khi hệ thống tự ghi nhận. Tồn kho thay đổi ngay; sai thì tạo chứng từ đảo.',
              }
            : CONFIRM[action];
          const button = (
            <Button
              key={action}
              type="button"
              variant={variant}
              disabled={busy}
              onClick={confirm ? undefined : () => void run(action)}
            >
              {label}
            </Button>
          );
          return confirm ? (
            <Popconfirm
              key={action}
              title={confirm.title}
              description={confirm.description}
              okText={label}
              cancelText="Huỷ"
              okType={action === 'post' || action === 'withdraw' ? 'primary' : 'danger'}
              disabled={busy}
              onConfirm={() => run(action)}
            >
              {button}
            </Popconfirm>
          ) : (
            button
          );
        })}
      </div>
      {document.status === 'APPROVED' && actions.includes('post') ? (
        <p className="mt-1 text-xs text-slate-500">Phiếu duyệt trước khi hệ thống tự ghi nhận.</p>
      ) : null}
      {error ? (
        <p role="alert" className="mb-4 mt-2 rounded-[0.65rem] border border-red-200 bg-red-50 px-4 py-[0.8rem] text-red-800">
          {error}
        </p>
      ) : null}
      <RejectReasonDialog
        open={rejecting}
        documentCode={document.code}
        busy={busy}
        onCancel={() => setRejecting(false)}
        onConfirm={(reason) => void reject(reason)}
      />
    </div>
  );
}

function audit(
  userName: (id?: string) => string,
  label: string,
  who?: string,
  when?: string,
) {
  if (!who && !when) return null;
  return (
    <div className="flex flex-col gap-[0.1rem] rounded-lg border border-slate-200 px-[0.65rem] py-2 text-xs [&_span]:text-xs [&_span]:font-bold [&_span]:text-slate-500 [&_small]:text-slate-500">
      <span>{label}</span>
      <strong>{formatDateTime(when)}</strong>
      {who ? <small>Người thực hiện: {userName(who)}</small> : null}
    </div>
  );
}

/**
 * Chi tiết chứng từ: phần đầu, dòng (lô, hạn dùng, serial, giá vốn sau ghi sổ),
 * lịch sử lập, gửi, duyệt, từ chối, ghi sổ, huỷ và các nút theo trạng thái.
 */
export function StockDocumentDetail({
  document,
  capabilities,
  onEdit,
  onChanged,
  onClose,
}: {
  document: StockDocument;
  capabilities: StockDocumentCapabilities;
  onEdit?: (document: StockDocument) => void;
  onChanged: (document: StockDocument, message: string) => void;
  onClose: () => void;
}) {
  const userName = useUserLabel();
  const posted = document.status === 'POSTED';
  // Nhật ký đầy đủ chỉ có khi xem chi tiết một chứng từ (danh sách không kèm): tải thêm, lỗi thì dùng các mốc lần gần nhất.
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
    // Tải lại khi chứng từ đổi trạng thái hoặc được sửa (updatedAt đổi).
  }, [document.id, document.status, document.updatedAt]);
  // Bảng dòng chỉ xem, ngắn nên không phân trang; vẫn sắp xếp mọi cột, kéo co giãn cột, chữ xuống dòng.
  const columns: DataColumn<StockDocumentLine>[] = [
    { key: 'lineNo', header: '#', width: 44, minWidth: 36, align: 'right', sortValue: (line) => line.lineNo, render: (line) => line.lineNo },
    {
      key: 'material',
      header: 'Mặt hàng',
      width: 240,
      minWidth: 140,
      sortValue: (line) => line.materialCode,
      render: (line) => (
        <span className="flex flex-col">
          <span className="break-words font-medium">{line.materialCode}</span>
          <span className="break-words text-xs text-slate-500">{line.materialName}</span>
        </span>
      ),
    },
    {
      key: 'direction',
      header: 'Chiều',
      width: 90,
      minWidth: 80,
      sortValue: (line) => line.direction,
      render: (line) => (
        <span className={line.direction === 'IN' ? 'font-semibold text-emerald-700' : 'font-semibold text-red-700'}>
          {line.direction === 'IN' ? 'Nhập' : 'Xuất'}
        </span>
      ),
    },
    {
      key: 'quantity',
      header: 'Số lượng',
      width: 100,
      minWidth: 84,
      align: 'right',
      sortValue: (line) => line.quantity,
      render: (line) => <QuantityText direction={line.direction === 'IN' ? 'in' : 'out'} value={line.quantity} />,
    },
    unitColumn((line) => line.unit),
    {
      key: 'unitCost',
      header: 'Đơn giá',
      width: 120,
      minWidth: 90,
      align: 'right',
      sortValue: (line) => line.unitCost ?? 0,
      render: (line) => <span className="tabular-nums">{line.unitCost ? formatNumber(line.unitCost) : '—'}</span>,
    },
    {
      key: 'costAmount',
      header: 'Giá vốn dòng',
      width: 130,
      minWidth: 92,
      align: 'right',
      sortValue: (line) => (posted ? (line.costAmount ?? -1) : -1),
      render: (line) =>
        posted && line.costAmount !== undefined ? (
          <span className="tabular-nums">{formatNumber(line.costAmount)}</span>
        ) : (
          <span className="text-xs text-slate-500">Sau ghi sổ</span>
        ),
    },
    {
      key: 'lot',
      header: 'Lô / hạn dùng',
      width: 160,
      minWidth: 110,
      sortValue: (line) => line.lotNo ?? '',
      render: (line) =>
        line.lotNo ? (
          <span className="flex flex-col">
            <span className="break-words font-medium">{line.lotNo}</span>
            {line.lotExpiresOn ? <span className="text-xs text-slate-500">HSD {formatDate(line.lotExpiresOn)}</span> : null}
          </span>
        ) : (
          '—'
        ),
    },
    {
      key: 'serials',
      header: 'Serial',
      width: 200,
      minWidth: 110,
      sortValue: (line) => line.serials?.length ?? 0,
      render: (line) => (line.serials?.length ? <span className="break-all font-mono text-xs">{line.serials.join(', ')}</span> : '—'),
    },
  ];
  const totalCost = document.lines.reduce(
    (sum, line) => sum + (line.costAmount ?? 0),
    0,
  );

  return (
    <Sheet onEscape={onClose} onBackdropClick={onClose}>
      <SheetContent
        className="max-w-[min(1080px,96vw)]"
        aria-label={`Chứng từ ${document.code}`}
      >
        <SheetHeader>
          <SheetTitle>
            <span className="inline-flex items-center gap-2.5">
              Chứng từ {document.code}{' '}
              <DocumentStatusBadge status={document.status} />
            </span>
          </SheetTitle>
          <DialogCloseButton onClick={onClose} />
        </SheetHeader>
        <SheetBody className="bg-white">
          <div className="mb-[0.85rem] grid grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-3 [&>div]:flex [&>div]:flex-col [&>div]:gap-[0.15rem] [&_span]:text-xs [&_span]:font-bold [&_span]:text-slate-500 [&_small]:break-all [&_small]:text-xs [&_small]:text-slate-500">
            <div>
              <span>Loại</span>
              <strong>{STOCK_DOCUMENT_TYPE_LABEL[document.docType]}</strong>
            </div>
            <div>
              <span>
                {document.targetWarehouseCode ? 'Kho đi / kho đến' : 'Kho'}
              </span>
              <strong>
                {document.warehouseCode}
                {document.targetWarehouseCode
                  ? ` → ${document.targetWarehouseCode}`
                  : ''}
              </strong>
            </div>
            <div>
              <span>Ngày chứng từ</span>
              <strong>{formatDate(document.documentDate)}</strong>
            </div>
            <div>
              <span>Nguồn</span>
              <strong>{sourceTypeLabel(document.sourceType)}</strong>
              {document.sourceId ? <small>{document.sourceId}</small> : null}
            </div>
            {document.reversesDocumentId ? (
              <div>
                <span>Đảo của chứng từ</span>
                <strong>{document.reversesDocumentId.slice(0, 8)}</strong>
              </div>
            ) : null}
            {posted ? (
              <div>
                <span>Tổng giá vốn</span>
                <strong>{formatNumber(totalCost)}</strong>
              </div>
            ) : null}
          </div>
          {document.note ? (
            <p className="my-[0.35rem] text-xs text-slate-500">Ghi chú: {document.note}</p>
          ) : null}
          {document.rejectReason ? (
            <p className="my-[0.6rem] rounded-[0.55rem] border border-amber-200 bg-amber-50 px-[0.8rem] py-[0.6rem] text-xs text-amber-800">
              Lý do từ chối: {document.rejectReason}
            </p>
          ) : null}

          <DataTable<StockDocumentLine>
            tableId="inventory.document-detail.lines"
            aria-label="Dòng hàng của chứng từ"
            columns={columns}
            rows={document.lines}
            rowKey={(line) => line.id}
            pagination={false}
            className="rounded-lg border border-slate-200"
          />

          <h4 className="mb-2 mt-4 text-sm font-bold text-slate-900">Lịch sử xử lý</h4>
          {events?.length ? (
            <ol className="m-0 flex list-none flex-col gap-[0.45rem] p-0" aria-label="Nhật ký xử lý chứng từ">
              {events.map((event, index) => (
                <li
                  key={`${event.action}-${event.occurredAt}-${index}`}
                  className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 rounded-lg border border-slate-200 px-[0.65rem] py-2 text-xs"
                >
                  <strong className="text-slate-900">{STOCK_DOCUMENT_EVENT_LABELS[event.action] ?? event.action}</strong>
                  <span className="text-slate-500">{formatDateTime(event.occurredAt)}</span>
                  {event.actorId ? (
                    <span className="text-slate-700" title={event.actorId}>
                      {userName(event.actorId)}
                    </span>
                  ) : null}
                  {event.selfApproved ? (
                    <span className="rounded-full bg-amber-50 px-2 py-0.5 font-semibold text-amber-800">
                      Người lập tự {event.action === 'REVERSED' ? 'đảo' : 'duyệt'}
                    </span>
                  ) : null}
                  {event.note ? <span className="w-full break-words text-slate-600">{event.note}</span> : null}
                </li>
              ))}
            </ol>
          ) : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] gap-[0.6rem]">
            {audit(userName, 'Lập', document.createdBy, document.createdAt)}
            {audit(
              userName,
              'Gửi duyệt',
              document.submittedBy,
              document.submittedAt,
            )}
            {audit(userName, 'Duyệt', document.approvedBy, document.approvedAt)}
            {audit(
              userName,
              'Từ chối',
              document.rejectedBy,
              document.rejectedAt,
            )}
            {audit(userName, 'Ghi sổ', document.postedBy, document.postedAt)}
            {audit(userName, 'Huỷ', document.cancelledBy, document.cancelledAt)}
          </div>
          )}
        </SheetBody>
        <SheetFooter className="[&>div]:w-full">
          <DocumentActionBar
            document={document}
            capabilities={capabilities}
            onEdit={onEdit}
            onChanged={onChanged}
          />
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
