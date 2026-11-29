'use client';

import type {
  Material,
  Reservation,
  StockDocument,
  StockDocumentLine,
  StockDocumentType,
  Warehouse,
} from '@enterprise-platform/contracts-inventory';
import { Popconfirm, formatDate } from '@enterprise-platform/shared-ui';
import { PackageCheck, RotateCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  cancelStockDocument,
  loadReservations,
  loadStockDocuments,
  postStockDocument,
  updateStockDocument,
} from '../inventory-api';
import { RESERVATION_STATUS_LABEL, formatNumber } from '../inventory-labels';
import { useInventoryPermissions } from '../inventory-permissions';
import {
  ISSUE_REQUEST_TYPES,
  STOCK_DOCUMENT_TYPE_LABEL,
  documentToDraft,
  draftLineToInput,
  issueLineProgress,
  issueReadiness,
  issueSourceText,
  salesReturnOriginalCode,
  sourceTypeLabel,
  splitLineByLots,
  validateDraft,
  validationMessages,
  type DocumentDraft,
  type DraftLine,
} from '../stock-document.model';
import { DocumentStatusBadge, LotPickerDrawer, SerialPickerDrawer, errorMessage } from './stock-document-parts';
import { DocumentQuantityText, ListHeader, QuantityText, documentQuantity, unitColumn } from './movement-cells';
import { Button } from '../ui/button';
import { cn } from '../ui/cn';
import { DataTable, type DataColumn } from '../ui/data-table';
import { FillCard } from '../ui/fill-card';
import { FilterBar, FilterReset, FilterSelect } from '../ui/filter-bar';

const TYPE_OPTIONS = [
  { value: '', label: 'Xuất bán và xuất bảo hành' },
  ...ISSUE_REQUEST_TYPES.map((type) => ({ value: type, label: STOCK_DOCUMENT_TYPE_LABEL[type] })),
];

/**
 * Thủ kho xử lý yêu cầu xuất từ đơn bán (T1-31). Bán hàng tạo chứng từ xuất
 * NHÁP (xuất bán, xuất bảo hành) gắn giữ hàng; ở đây thủ kho xem giữ hàng còn
 * bao nhiêu chưa xuất, chọn lô theo FEFO, quét serial rồi ghi sổ. Xuất theo đơn
 * đã duyệt nên ghi sổ thẳng từ Nháp, không qua Chờ duyệt.
 */
export function IssueRequestPanel({
  warehouses,
  materials,
  onNotice,
  onStockChanged,
}: {
  warehouses: readonly Warehouse[];
  materials: readonly Material[];
  onNotice: (message: string) => void;
  onStockChanged?: () => void;
}) {
  const { canWriteTransactions } = useInventoryPermissions();
  const [docType, setDocType] = useState('');
  const [sourceType, setSourceType] = useState('');
  const [warehouseCode, setWarehouseCode] = useState('');
  const [documents, setDocuments] = useState<StockDocument[]>([]);
  /** Phiếu nhập trả nháp Bán hàng yêu cầu khi huỷ đơn đã xuất (sửa, ghi sổ trên màn chứng từ). */
  const [returnDrafts, setReturnDrafts] = useState<StockDocument[]>([]);
  const [reservations, setReservations] = useState<Reservation[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [selectedId, setSelectedId] = useState<string>();

  const reload = useCallback(async () => {
    setLoading(true);
    setError(undefined);
    try {
      const [page, reservationRows, returns] = await Promise.all([
        loadStockDocuments({
          docTypes: docType ? [docType as StockDocumentType] : ISSUE_REQUEST_TYPES,
          status: 'DRAFT',
          warehouseCode: warehouseCode || undefined,
          limit: 200,
        }),
        loadReservations(),
        // Danh sách phụ: lỗi thì bỏ qua, không chặn yêu cầu xuất.
        loadStockDocuments({ docType: 'RECEIPT_SALES_RETURN', status: 'DRAFT', sourceType: 'crm_delivery', warehouseCode: warehouseCode || undefined, limit: 100 }).catch(
          () => ({ items: [] as StockDocument[] }),
        ),
      ]);
      setDocuments([...page.items]);
      setReservations(reservationRows);
      setReturnDrafts([...returns.items]);
    } catch (cause) {
      setError(errorMessage(cause, 'Không tải được yêu cầu xuất.'));
    } finally {
      setLoading(false);
    }
  }, [docType, warehouseCode]);

  useEffect(() => {
    void reload();
  }, [reload]);

  /** Lọc nguồn ở client: danh sách nguồn lấy từ chính các yêu cầu đang có. */
  const sourceOptions = useMemo(() => {
    const values = [...new Set(documents.map((item) => item.sourceType ?? ''))];
    return [
      { value: '', label: 'Mọi nguồn' },
      ...values.filter(Boolean).map((value) => ({ value, label: sourceTypeLabel(value), description: value })),
    ];
  }, [documents]);
  const visible = documents.filter((item) => !sourceType || item.sourceType === sourceType);
  const selected = documents.find((item) => item.id === selectedId);

  const columns: DataColumn<StockDocument>[] = [
    {
      key: 'code',
      header: 'Chứng từ',
      width: 200,
      minWidth: 112,
      sortValue: (document) => document.code,
      render: (document) => (
        <span className="flex flex-col">
          <span className="break-words font-semibold text-blue-700">{document.code}</span>
          <span className="break-words text-xs text-slate-500">
            {STOCK_DOCUMENT_TYPE_LABEL[document.docType]} · {formatDate(document.documentDate)}
          </span>
        </span>
      ),
    },
    {
      key: 'warehouse',
      header: 'Kho',
      width: 100,
      minWidth: 64,
      sortValue: (document) => document.warehouseCode,
      render: (document) => document.warehouseCode,
    },
    {
      key: 'source',
      header: 'Nguồn',
      width: 160,
      minWidth: 88,
      sortValue: (document) => sourceTypeLabel(document.sourceType),
      render: (document) => (
        <span className="flex flex-col">
          <span className="break-words">{sourceTypeLabel(document.sourceType)}</span>
          {/* Ghi chú của phân hệ nguồn ("Giao hàng đơn DH…, đợt DH…-01") dễ đọc hơn mảnh mã nguồn. */}
          {document.note || document.sourceId ? <span className="break-words text-xs text-slate-500">{issueSourceText(document)}</span> : null}
        </span>
      ),
    },
    {
      key: 'qty',
      header: 'Số lượng',
      width: 100,
      minWidth: 80,
      align: 'right',
      sortValue: (document) => documentQuantity(document).total,
      render: (document) => <DocumentQuantityText direction="out" document={document} />,
    },
    unitColumn((document) => documentQuantity(document).unit, { isMixed: (document) => documentQuantity(document).mixed }),
  ];

  return (
    <div className="grid grid-cols-1 items-stretch gap-4 min-[1201px]:grid-cols-[minmax(0,44fr)_minmax(0,56fr)]">
      <FillCard>
        <ListHeader title="Yêu cầu xuất từ đơn bán" subtitle={`${visible.length} chứng từ nháp chờ xuất`}>
          <Button type="button" variant="outline" onClick={() => void reload()} disabled={loading}>
            <RotateCw size={15} /> Tải lại
          </Button>
        </ListHeader>
        <FilterBar>
          <FilterSelect aria-label="Loại yêu cầu" className="w-[150px]" value={docType} options={TYPE_OPTIONS} onChange={setDocType} />
          <FilterSelect aria-label="Nguồn" className="w-[110px]" value={sourceType} options={sourceOptions} onChange={setSourceType} />
          <FilterSelect
            aria-label="Kho"
            className="w-[110px]"
            searchable
            value={warehouseCode}
            options={[{ value: '', label: 'Mọi kho' }, ...warehouses.map((item) => ({ value: item.code, label: `${item.code} - ${item.name}` }))]}
            onChange={setWarehouseCode}
          />
          {docType || sourceType || warehouseCode ? (
            <FilterReset
              onClick={() => {
                setDocType('');
                setSourceType('');
                setWarehouseCode('');
              }}
            />
          ) : null}
        </FilterBar>
        {error ? (
          <p role="alert" className="m-3 rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-800">
            {error}
          </p>
        ) : null}
        <DataTable<StockDocument>
          tableId="inventory.issue-requests.list"
          aria-label="Yêu cầu xuất từ đơn bán"
          columns={columns}
          rows={visible}
          rowKey={(document) => document.id}
          loading={loading}
          selectedKey={selectedId ?? null}
          onRowClick={(document) => setSelectedId(document.id)}
          className="min-h-0 flex-1"
          empty="Không có yêu cầu xuất nào đang chờ."
          pagination={{ defaultPageSize: 20 }}
        />
        {returnDrafts.length ? (
          // Danh sách phụ, mặc định thu gọn để bảng yêu cầu xuất giữ đủ chỗ trong một khung hình.
          <details className="flex-none border-t border-slate-200 px-4 py-2" aria-label="Phiếu nhập trả chờ ghi sổ">
            <summary className="cursor-pointer text-sm font-bold text-slate-900">
              Phiếu nhập trả từ đơn bán đã huỷ ({returnDrafts.length})
            </summary>
            <p className="my-1 text-xs text-slate-500">
              Hàng đã xuất của đơn bị huỷ. Mở phiếu để sửa số lượng (trả một phần) hoặc kho nhận rồi ghi sổ; Bán hàng nhận số đã trả.
            </p>
            <ul className="m-0 flex max-h-32 list-none flex-col gap-1 overflow-y-auto p-0">
              {returnDrafts.map((document) => {
                const original = salesReturnOriginalCode(document);
                return (
                  <li key={document.id} className="text-sm">
                    <a className="font-semibold text-blue-700" href={`#stock/movements/${encodeURIComponent(document.id)}`}>
                      {document.code}
                    </a>{' '}
                    · kho {document.warehouseCode} · {formatNumber(document.lines.reduce((sum, line) => sum + line.quantity, 0))}
                    {original ? ` · theo chứng từ xuất ${original}` : ''}
                  </li>
                );
              })}
            </ul>
          </details>
        ) : null}
      </FillCard>

      <FillCard className="min-w-0">
        <div className="min-h-0 flex-1 overflow-y-auto">
          {selected ? (
            <IssueRequestWorkbench
              key={`${selected.id}:${selected.updatedAt}`}
              document={selected}
              reservations={reservations}
              warehouses={warehouses}
              materials={materials}
              canWrite={canWriteTransactions}
              onSaved={(document, message) => {
                onNotice(message);
                if (document.status !== 'DRAFT') setSelectedId(undefined);
                if (document.status === 'POSTED') onStockChanged?.();
                void reload();
              }}
            />
          ) : (
            <p className="m-0 px-4 py-14 text-center text-sm text-slate-500">Chọn một yêu cầu xuất ở danh sách bên trái.</p>
          )}
        </div>
      </FillCard>
    </div>
  );
}

function IssueRequestWorkbench({
  document,
  reservations,
  warehouses,
  materials,
  canWrite,
  onSaved,
}: {
  document: StockDocument;
  reservations: readonly Reservation[];
  warehouses: readonly Warehouse[];
  materials: readonly Material[];
  canWrite: boolean;
  onSaved: (document: StockDocument, message: string) => void;
}) {
  const [draft, setDraft] = useState<DocumentDraft>(() => documentToDraft(document));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [showErrors, setShowErrors] = useState(false);
  const [serialLine, setSerialLine] = useState<string>();
  const [lotLine, setLotLine] = useState<string>();

  const materialByCode = useMemo(() => new Map(materials.map((item) => [item.code, item])), [materials]);
  const serializedCodes = useMemo(
    () => new Set(materials.filter((item) => item.isSerialized).map((item) => item.code)),
    [materials],
  );
  const warehouse = warehouses.find((item) => item.code === document.warehouseCode);

  /** Dòng đang sửa đổi thành dạng dòng chứng từ để tính tiến độ trên lựa chọn chưa lưu. */
  const workingLines: StockDocumentLine[] = draft.lines.map((line, index) => ({
    id: line.key,
    lineNo: index + 1,
    materialId: materialByCode.get(line.materialCode)?.id ?? '',
    materialCode: line.materialCode,
    materialName: materialByCode.get(line.materialCode)?.name ?? line.materialCode,
    unit: materialByCode.get(line.materialCode)?.unit,
    quantity: line.quantity,
    direction: 'OUT',
    unitCost: 0,
    reservationId: line.reservationId,
    lotNo: line.lotNo,
    lotExpiresOn: line.lotExpiresOn,
    serials: line.serials,
  }));
  const progress = issueLineProgress({ warehouseId: document.warehouseId, lines: workingLines }, reservations, serializedCodes);
  const problems = issueReadiness(progress);
  const validation = validateDraft(draft, materialByCode, { forPosting: true });
  const messages = showErrors ? [...validationMessages(validation), ...problems] : [];

  const linked = [...new Set(draft.lines.map((line) => line.reservationId).filter(Boolean))]
    .map((id) => reservations.find((item) => item.id === id))
    .filter((item): item is Reservation => Boolean(item));

  const patchLine = (key: string, next: Partial<DraftLine>) =>
    setDraft((current) => ({
      ...current,
      lines: current.lines.map((line) => (line.key === key ? { ...line, ...next } : line)),
    }));

  const save = async (post: boolean) => {
    setShowErrors(true);
    const check = validateDraft(draft, materialByCode, { forPosting: post });
    if (!check.valid || (post && problems.length > 0)) return;
    setBusy(true);
    setError(undefined);
    try {
      const saved = await updateStockDocument(document.id, {
        lines: draft.lines.map((line) => draftLineToInput(document.docType, line)),
      });
      if (!post) {
        onSaved(saved, `Đã lưu lựa chọn lô, serial cho ${saved.code}.`);
        return;
      }
      const posted = await postStockDocument(saved.id);
      onSaved(posted.document, `Đã ghi sổ ${posted.document.code}; CRM sẽ nhận số đã giao và serial.`);
    } catch (cause) {
      setError(errorMessage(cause, 'Không lưu được chứng từ.'));
    } finally {
      setBusy(false);
    }
  };

  const cancel = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const cancelled = await cancelStockDocument(document.id);
      onSaved(cancelled, `Đã huỷ ${cancelled.code}.`);
    } catch (cause) {
      setError(errorMessage(cause, 'Không huỷ được chứng từ.'));
    } finally {
      setBusy(false);
    }
  };

  const pickButton = 'h-auto w-full justify-start whitespace-normal border-dashed border-blue-300 bg-blue-50 px-2 py-1 text-left text-sm font-normal text-blue-700 hover:bg-blue-100';
  const columns: DataColumn<StockDocumentLine>[] = [
    { key: 'lineNo', header: '#', width: 40, minWidth: 32, align: 'right', sortValue: (line) => line.lineNo, render: (line) => line.lineNo },
    {
      key: 'material',
      header: 'Mặt hàng',
      width: 180,
      minWidth: 100,
      sortValue: (line) => line.materialCode,
      render: (line) => (
        <span className="flex flex-col">
          <span className="break-words font-medium">{line.materialCode}</span>
          <span className="break-words text-xs text-slate-500">{line.materialName}</span>
        </span>
      ),
    },
    {
      key: 'quantity',
      header: 'Xuất',
      width: 80,
      minWidth: 80,
      align: 'right',
      sortValue: (line) => line.quantity,
      render: (line) => <QuantityText direction="out" value={line.quantity} />,
    },
    unitColumn((line) => line.unit),
    {
      key: 'reservation',
      header: 'Giữ hàng / còn chưa xuất',
      width: 190,
      minWidth: 110,
      sortValue: (line) => progress[line.lineNo - 1]?.outstanding ?? -1,
      render: (line) => {
        const item = progress[line.lineNo - 1];
        if (!line.reservationId) return <span className="text-xs text-slate-500">Không gắn giữ hàng</span>;
        return (
          <span className="flex flex-col">
            <span className="break-words font-medium">{item?.reservationCode ?? line.reservationId.slice(0, 8)}</span>
            {item?.outstanding !== undefined ? (
              <span className="break-words text-xs text-slate-500">
                Giữ {formatNumber(item.reserved ?? 0)}, đã xuất {formatNumber(item.issued ?? 0)}, còn {formatNumber(item.outstanding)}
              </span>
            ) : null}
          </span>
        );
      },
    },
    {
      key: 'lot',
      header: 'Lô',
      width: 150,
      minWidth: 88,
      sortValue: (line) => line.lotNo ?? '',
      render: (line) => {
        if (serializedCodes.has(line.materialCode)) return <span className="text-xs text-slate-500">Theo serial</span>;
        return (
          <Button type="button" variant="outline" size="xs" className={pickButton} disabled={!canWrite} onClick={() => setLotLine(line.id)}>
            {line.lotNo ? `${line.lotNo}${line.lotExpiresOn ? ` · HSD ${formatDate(line.lotExpiresOn)}` : ''}` : 'Chọn lô (FEFO)'}
          </Button>
        );
      },
    },
    {
      key: 'serial',
      header: 'Serial',
      width: 110,
      minWidth: 92,
      sortValue: (line) => line.serials?.length ?? 0,
      render: (line) => {
        if (!serializedCodes.has(line.materialCode)) return <span className="text-slate-400">—</span>;
        const missing = progress[line.lineNo - 1]?.missingSerials ?? 0;
        return (
          <Button
            type="button"
            variant="outline"
            size="xs"
            className={cn(pickButton, missing > 0 && 'border-amber-400 bg-amber-50 text-amber-800 hover:bg-amber-100')}
            disabled={!canWrite}
            onClick={() => setSerialLine(line.id)}
          >
            {line.serials?.length ?? 0}/{Math.trunc(line.quantity)} serial
          </Button>
        );
      },
    },
  ];

  const serialTarget = draft.lines.find((line) => line.key === serialLine);
  const lotTarget = draft.lines.find((line) => line.key === lotLine);

  return (
    <div className="flex min-h-full flex-col">
      <div className="flex-1 px-3 pt-3">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="m-0 flex flex-wrap items-center gap-2 text-base font-bold tracking-tight text-slate-900">
            {document.code} <DocumentStatusBadge status={document.status} />
          </h3>
          <span className="text-sm tabular-nums text-slate-500">
            {STOCK_DOCUMENT_TYPE_LABEL[document.docType]} · kho {document.warehouseCode} · {formatDate(document.documentDate)}
          </span>
        </div>
      </div>
      <div className="mb-[0.85rem] grid grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-3 [&>div]:flex [&>div]:flex-col [&>div]:gap-[0.15rem] [&_span]:text-xs [&_span]:font-bold [&_span]:text-slate-500 [&_small]:break-all [&_small]:text-xs [&_small]:text-slate-500">
        <div>
          <span>Nguồn</span>
          <strong>{sourceTypeLabel(document.sourceType)}</strong>
          {document.sourceId ? <small>{document.sourceId}</small> : null}
        </div>
        {linked.map((reservation) => (
          <div key={reservation.id}>
            <span>Giữ hàng</span>
            <strong>
              {reservation.reservationCode} · {RESERVATION_STATUS_LABEL[reservation.status]}
            </strong>
            {reservation.expiresAt ? <small>Hết hạn giữ {formatDate(reservation.expiresAt)}</small> : null}
          </div>
        ))}
      </div>
      {document.note ? <p className="my-[0.35rem] text-xs text-slate-500">Ghi chú: {document.note}</p> : null}

      <DataTable<StockDocumentLine>
        tableId="inventory.issue-requests.lines"
        aria-label="Dòng hàng của yêu cầu xuất"
        columns={columns}
        rows={workingLines}
        rowKey={(line) => line.id}
        pagination={false}
        className="rounded-lg border border-slate-200"
      />

      {problems.length && !showErrors ? (
        <p className="my-[0.6rem] rounded-lg border border-amber-200 bg-amber-50 px-[0.8rem] py-[0.6rem] text-xs text-amber-800">{problems.join(' ')}</p>
      ) : null}
      {messages.length || error ? (
        <div role="alert" className="mt-3 rounded-[0.65rem] border border-red-200 bg-red-50 px-4 py-3 text-red-800">
          {error ? <div>{error}</div> : null}
          {messages.map((message) => (
            <div key={message}>{message}</div>
          ))}
        </div>
      ) : null}

      </div>

      <div className="sticky bottom-0 z-10 border-t border-slate-200 bg-white px-3 py-3">
      {canWrite ? (
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Popconfirm
            title="Huỷ yêu cầu xuất?"
            description="Chứng từ chuyển sang Đã huỷ; giữ hàng của đơn vẫn còn đến khi CRM nhả."
            okText="Huỷ chứng từ"
            cancelText="Không"
            disabled={busy}
            onConfirm={cancel}
          >
            <Button type="button" variant="destructive" disabled={busy}>
              Huỷ chứng từ
            </Button>
          </Popconfirm>
          <Button type="button" variant="outline" disabled={busy} onClick={() => void save(false)}>
            Lưu lựa chọn
          </Button>
          <Popconfirm
            title="Ghi sổ xuất kho?"
            description="Tồn và phần đã giữ giảm ngay; CRM nhận số đã giao, serial và giá vốn."
            okText="Ghi sổ"
            cancelText="Huỷ"
            okType="primary"
            disabled={busy || problems.length > 0 || !validation.valid}
            onConfirm={() => save(true)}
          >
            <Button
              type="button"
             
              disabled={busy}
              onClick={problems.length > 0 || !validation.valid ? () => setShowErrors(true) : undefined}
            >
              <PackageCheck size={15} /> Ghi sổ
            </Button>
          </Popconfirm>
        </div>
      ) : (
        <p className="m-0 text-sm text-slate-500">Cần quyền ghi phát sinh tồn kho để xử lý yêu cầu xuất.</p>
      )}
      </div>

      {serialTarget ? (
        <SerialPickerDrawer
          open
          materialCode={serialTarget.materialCode}
          materialName={materialByCode.get(serialTarget.materialCode)?.name}
          warehouse={warehouse}
          quantity={serialTarget.quantity}
          value={serialTarget.serials}
          inbound={false}
          onApply={(serials) => {
            patchLine(serialTarget.key, { serials });
            setSerialLine(undefined);
          }}
          onClose={() => setSerialLine(undefined)}
        />
      ) : null}
      {lotTarget ? (
        <LotPickerDrawer
          open
          materialCode={lotTarget.materialCode}
          warehouseCode={document.warehouseCode}
          quantity={lotTarget.quantity}
          unit={materialByCode.get(lotTarget.materialCode)?.unit}
          current={lotTarget.lotNo}
          onApply={(allocations) => {
            setDraft((current) => ({
              ...current,
              lines: current.lines.flatMap((line) =>
                line.key === lotTarget.key ? splitLineByLots(lotTarget, allocations) : [line],
              ),
            }));
            setLotLine(undefined);
          }}
          onClose={() => setLotLine(undefined)}
        />
      ) : null}
    </div>
  );
}
