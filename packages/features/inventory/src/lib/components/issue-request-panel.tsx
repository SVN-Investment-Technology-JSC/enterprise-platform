'use client';

import type {
  IssueReadiness,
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
  createMaterialProposal,
  loadIssueReadiness,
  loadReservations,
  loadStockDocuments,
  postStockDocument,
  rejectIssueRequest,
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
  contestedLines,
  contestedSummary,
  readinessGuidance,
  salesReturnOriginalCode,
  shortageProposalLines,
  sourceTypeLabel,
  splitLineByLots,
  validateDraft,
  validationMessages,
  type DocumentDraft,
  type DraftLine,
} from '../stock-document.model';
import { ContestedBadge, DocumentStatusBadge, LotPickerDrawer, ReadinessBadge, RejectReasonDialog, SerialPickerDrawer, errorMessage } from './stock-document-parts';
import { DocumentQuantityText, ListHeader, QuantityText, UnitTag, documentQuantity, unitColumn } from './movement-cells';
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
 * Thủ kho xử lý phiếu yêu cầu xuất từ đơn bán (T1-31). Bán hàng gửi phiếu (xuất bán, xuất bảo hành); ở đây thủ kho xem
 * tình trạng hàng so với tồn từng kho, đổi kho xuất, chọn lô theo FEFO, quét serial rồi xác nhận xuất kho. Phiếu thiếu
 * hàng thì tạo đề xuất vật tư và chờ hàng về; phiếu không hợp lệ thì từ chối kèm lý do để người bán sửa. Xuất theo đơn
 * đã duyệt nên xác nhận thẳng, không qua Chờ duyệt. (Bên dưới, "xác nhận" là ghi sổ chứng từ kho.)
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
  /** Tình trạng hàng theo id phiếu; lỗi tải thì để trống, không chặn xác nhận (server vẫn kiểm tồn). */
  const [readiness, setReadiness] = useState<ReadonlyMap<string, IssueReadiness>>(new Map());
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
      const ids = page.items.slice(0, 100).map((item) => item.id);
      const rows = await loadIssueReadiness(ids).catch(() => [] as IssueReadiness[]);
      setReadiness(new Map(rows.map((row) => [row.documentId, row])));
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
    {
      key: 'readiness',
      header: 'Tình trạng hàng',
      width: 170,
      minWidth: 120,
      sortValue: (document) => readiness.get(document.id)?.tier ?? '',
      render: (document) => {
        const row = readiness.get(document.id);
        if (!row) return <span className="text-slate-400">—</span>;
        return (
          <span className="flex flex-wrap items-center gap-1">
            <ReadinessBadge tier={row.tier} />
            {row.contested ? <ContestedBadge /> : null}
          </span>
        );
      },
    },
  ];

  return (
    <div className="grid grid-cols-1 items-stretch gap-4 min-[1201px]:grid-cols-[minmax(0,44fr)_minmax(0,56fr)]">
      <FillCard>
        <ListHeader title="Phiếu yêu cầu xuất từ đơn bán" subtitle={`${visible.length} phiếu chờ xác nhận`}>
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
          aria-label="Phiếu yêu cầu xuất từ đơn bán"
          columns={columns}
          rows={visible}
          rowKey={(document) => document.id}
          loading={loading}
          selectedKey={selectedId ?? null}
          onRowClick={(document) => setSelectedId(document.id)}
          className="min-h-0 flex-1"
          empty="Không có phiếu yêu cầu xuất nào đang chờ."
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
              readiness={readiness.get(selected.id)}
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
            <p className="m-0 px-4 py-14 text-center text-sm text-slate-500">Chọn một phiếu yêu cầu xuất ở danh sách bên trái.</p>
          )}
        </div>
      </FillCard>
    </div>
  );
}

function IssueRequestWorkbench({
  document,
  reservations,
  readiness,
  warehouses,
  materials,
  canWrite,
  onSaved,
}: {
  document: StockDocument;
  reservations: readonly Reservation[];
  readiness: IssueReadiness | undefined;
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
  const [rejecting, setRejecting] = useState(false);
  const [proposalCode, setProposalCode] = useState<string>();

  const materialByCode = useMemo(() => new Map(materials.map((item) => [item.code, item])), [materials]);
  const serializedCodes = useMemo(
    () => new Set(materials.filter((item) => item.isSerialized).map((item) => item.code)),
    [materials],
  );
  const warehouse = warehouses.find((item) => item.code === document.warehouseCode);
  /** Phiếu do phân hệ khác gửi sang (có nguồn) thì thủ kho từ chối kèm lý do; phiếu tự lập thì chỉ huỷ. */
  const fromSource = Boolean(document.sourceType && document.sourceId);
  const guidance = readinessGuidance(readiness);
  /** Chưa đủ hàng thì không xác nhận được; chưa tải được tình trạng thì để server kiểm. */
  const notReady = readiness !== undefined && readiness.tier !== 'READY';
  const proposalLines = shortageProposalLines(readiness);
  const stockByCode = new Map((readiness?.lines ?? []).map((line) => [line.materialCode, line]));
  const hasHeldLines = document.lines.some((line) => line.reservationId);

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
    if (!check.valid || (post && (problems.length > 0 || notReady))) return;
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
      onSaved(posted.document, `Đã xác nhận xuất kho ${posted.document.code}; Bán hàng sẽ nhận số đã giao và serial.`);
    } catch (cause) {
      setError(errorMessage(cause, 'Không lưu được chứng từ.'));
    } finally {
      setBusy(false);
    }
  };

  const reject = async (reason: string) => {
    setBusy(true);
    setError(undefined);
    try {
      const rejected = await rejectIssueRequest(document.id, reason);
      setRejecting(false);
      onSaved(rejected, `Đã từ chối ${rejected.code}; người bán nhận lý do để sửa đơn.`);
    } catch (cause) {
      setError(errorMessage(cause, 'Không từ chối được phiếu.'));
    } finally {
      setBusy(false);
    }
  };

  /** Đổi kho xuất của cả phiếu; lô và serial đã chọn thuộc kho cũ nên bỏ để chọn lại ở kho mới. */
  const changeWarehouse = async (code: string) => {
    if (!code || code === document.warehouseCode) return;
    setBusy(true);
    setError(undefined);
    try {
      const saved = await updateStockDocument(document.id, {
        warehouseCode: code,
        lines: draft.lines.map((line) => draftLineToInput(document.docType, { ...line, lotNo: undefined, lotExpiresOn: undefined, serials: [] })),
      });
      onSaved(saved, `Đã đổi kho xuất của ${saved.code} sang ${code}; chọn lại lô, serial nếu có.`);
    } catch (cause) {
      setError(errorMessage(cause, 'Không đổi được kho xuất.'));
    } finally {
      setBusy(false);
    }
  };

  const propose = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const proposal = await createMaterialProposal({
        sourceId: document.id,
        sourceCode: document.code,
        note: `Thiếu hàng để xuất theo phiếu ${document.code}`,
        lines: proposalLines,
      });
      setProposalCode(proposal.code);
    } catch (cause) {
      setError(errorMessage(cause, 'Không tạo được đề xuất vật tư.'));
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
  const reservationColumn: DataColumn<StockDocumentLine> = {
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
    };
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
      key: 'stock',
      header: 'Tồn khả dụng',
      width: 150,
      minWidth: 100,
      align: 'right',
      sortValue: (line) => stockByCode.get(line.materialCode)?.availableHere ?? -1,
      render: (line) => {
        const item = stockByCode.get(line.materialCode);
        if (!item) return <span className="text-slate-400">—</span>;
        return (
          <span className="flex flex-col items-end">
            <span className={cn('font-medium tabular-nums', item.tier === 'READY' ? 'text-slate-900' : item.tier === 'SHORTAGE' ? 'text-red-700' : 'text-amber-700')}>
              Kho này {formatNumber(item.availableHere)}
            </span>
            <span className="text-xs tabular-nums text-slate-500">Mọi kho {formatNumber(item.availableTotal)}</span>
            {item.competing.length ? (
              <span className={cn('text-xs tabular-nums', item.cumulativeShortage > 0 ? 'text-amber-700' : 'text-slate-500')}>
                {item.competing.length} phiếu chờ khác, tổng nhu cầu {formatNumber(item.openDemand)}
              </span>
            ) : null}
          </span>
        );
      },
    },
    ...(hasHeldLines ? [reservationColumn] : []),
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
            {readiness ? <ReadinessBadge tier={readiness.tier} /> : null}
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
        <div>
          <span>Kho xuất</span>
          {canWrite && document.status === 'DRAFT' ? (
            <FilterSelect
              aria-label="Kho xuất của phiếu"
              className="w-full"
              searchable
              value={document.warehouseCode}
              options={warehouses.filter((item) => item.isActive || item.code === document.warehouseCode).map((item) => ({ value: item.code, label: `${item.code} - ${item.name}` }))}
              onChange={(code) => void changeWarehouse(code)}
            />
          ) : (
            <strong>{document.warehouseCode}</strong>
          )}
          <small>Thủ kho chọn kho xuất; đổi kho thì chọn lại lô, serial.</small>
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
      {guidance ? (
        <div
          role="status"
          className={cn(
            'mb-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border px-3 py-2 text-sm',
            readiness?.tier === 'SHORTAGE' ? 'border-red-200 bg-red-50 text-red-800' : 'border-amber-200 bg-amber-50 text-amber-800',
          )}
        >
          <span className="min-w-0 flex-1 break-words">{guidance}</span>
          {readiness?.tier === 'SHORTAGE' && canWrite ? (
            proposalCode ? (
              <span className="text-xs font-bold">Đã có đề xuất {proposalCode}</span>
            ) : (
              <Button type="button" size="sm" disabled={busy || proposalLines.length === 0} onClick={() => void propose()}>
                Tạo đề xuất vật tư
              </Button>
            )
          ) : null}
        </div>
      ) : null}

      <ContestedRequests readiness={readiness} />

      <DataTable<StockDocumentLine>
        tableId="inventory.issue-requests.lines"
        aria-label="Dòng hàng của phiếu yêu cầu xuất"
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
          {fromSource ? (
            <Button type="button" variant="destructive" disabled={busy} onClick={() => setRejecting(true)}>
              Từ chối
            </Button>
          ) : (
            <Popconfirm
              title="Huỷ phiếu yêu cầu xuất?"
              description="Phiếu chuyển sang Đã huỷ."
              okText="Huỷ phiếu"
              cancelText="Không"
              disabled={busy}
              onConfirm={cancel}
            >
              <Button type="button" variant="destructive" disabled={busy}>
                Huỷ phiếu
              </Button>
            </Popconfirm>
          )}
          <Button type="button" variant="outline" disabled={busy} onClick={() => void save(false)}>
            Lưu lựa chọn
          </Button>
          <Popconfirm
            title="Xác nhận xuất kho?"
            description="Tồn kho giảm ngay và chứng từ được lưu vào lịch sử; Bán hàng nhận số đã giao, serial và giá vốn."
            okText="Xác nhận xuất"
            cancelText="Huỷ"
            okType="primary"
            disabled={busy || problems.length > 0 || !validation.valid || notReady}
            onConfirm={() => save(true)}
          >
            <Button
              type="button"
              disabled={busy || notReady}
              title={notReady ? 'Chưa đủ hàng ở kho này: xử lý theo hướng dẫn phía trên trước khi xác nhận.' : undefined}
              onClick={problems.length > 0 || !validation.valid ? () => setShowErrors(true) : undefined}
            >
              <PackageCheck size={15} /> Xác nhận xuất kho
            </Button>
          </Popconfirm>
        </div>
      ) : (
        <p className="m-0 text-sm text-slate-500">Cần quyền ghi phát sinh tồn kho để xử lý phiếu yêu cầu xuất.</p>
      )}
      </div>

      <RejectReasonDialog
        open={rejecting}
        documentCode={document.code}
        busy={busy}
        onCancel={() => setRejecting(false)}
        onConfirm={(reason) => void reject(reason)}
      />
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

/** Các phiếu chờ khác cùng cần hàng, xếp theo hạn giao: chỉ để thủ kho cân nhắc, không khoá thao tác nào. */
function ContestedRequests({ readiness }: { readonly readiness: IssueReadiness | undefined }) {
  const lines = contestedLines(readiness);
  const summary = contestedSummary(readiness);
  if (!summary) return null;
  return (
    <section role="status" aria-label="Phiếu chờ khác cùng cần hàng" className="mb-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
      <p className="m-0 break-words">{summary}</p>
      <div className="mt-2 flex flex-col gap-2">
        {lines.map((line) => (
          <div key={line.materialCode} className="min-w-0 rounded-md border border-amber-200 bg-white px-3 py-2">
            <p className="m-0 break-words text-xs font-medium text-slate-800">
              {line.materialCode} · {line.materialName}: tồn mọi kho {formatNumber(line.availableTotal)}, tổng nhu cầu các phiếu chờ{' '}
              {formatNumber(line.openDemand)}, thiếu cộng dồn {formatNumber(line.cumulativeShortage)}
              <UnitTag unit={line.unit} />
            </p>
            <div className="overflow-x-auto">
              <table className="mt-1 w-full text-xs tabular-nums text-slate-700">
                <thead>
                  <tr className="text-left text-slate-500">
                    <th className="py-0.5 pr-3 font-medium">Phiếu</th>
                    <th className="py-0.5 pr-3 font-medium">Hạn giao</th>
                    <th className="py-0.5 text-right font-medium">Số cần</th>
                  </tr>
                </thead>
                <tbody>
                  {line.competing.map((entry) => (
                    <tr key={entry.documentId}>
                      <td className="py-0.5 pr-3">{entry.documentCode}</td>
                      <td className="py-0.5 pr-3">{formatDate(entry.documentDate)}</td>
                      <td className="py-0.5 text-right">{formatNumber(entry.quantity)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
