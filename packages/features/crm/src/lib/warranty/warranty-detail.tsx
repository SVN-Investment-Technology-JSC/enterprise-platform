'use client';

import {
  WARRANTY_CAUSE_LABELS,
  WARRANTY_DISPOSITION_LABELS,
  WARRANTY_DOCUMENT_KIND_LABELS,
  WARRANTY_DOCUMENT_STATUS_LABELS,
  WARRANTY_INSPECTION_LABELS,
  WARRANTY_REMEDY_LABELS,
  WARRANTY_SOURCE_LABELS,
  WARRANTY_STATUS_LABELS,
  type WarrantyCaseDetail,
  type WarrantyCaseLine,
  type WarrantyDeviceDocument,
  type WarrantyDisposition,
  type WarrantyDocument,
  type WarrantyInspectionResult,
  type WarrantyRemedy,
  type WarrantySerialHistory,
} from '@enterprise-platform/contracts-crm';
import { Popconfirm, SearchableSelect, toast } from '@enterprise-platform/shared-ui';
import { AlertTriangle, CalendarDays, FileText, PackageCheck, RefreshCw, ShoppingCart, XCircle } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { CrmDialog, Field, StatusPill } from '../components/crm-ui';
import { WarehouseSelect } from '../components/warehouse-select';
import {
  errorMessage,
  getWarrantyCase,
  inspectWarrantyLine,
  listWarrantyDeviceDocuments,
  loadSerialHistory,
  resolveWarrantyLine,
  warrantyAction,
} from '../crm-api';
import { labelOptions, useCrm } from '../crm-context';
import { DocumentsPanel } from '../documents';
import { formatDay, formatQuantity } from '../fulfillment.model';
import { formatMoney } from '../sales.model';
import styles from '../sales.module.scss';
import {
  ActionMenu,
  Callout,
  Card,
  ChipGroup,
  DataTable,
  DateCell,
  DetailHeader,
  DetailLayout,
  DetailPage,
  EmptyState,
  ErrorState,
  FieldGroup,
  FilePreview,
  FlowList,
  FormSection,
  InfoItem,
  InfoList,
  LoadingState,
  MetaItem,
  MoneyCell,
  NUMERIC_COLUMN,
  PersonById,
  TabBar,
  TextCell,
  actionsColumn,
  formatDisplayDate,
  formatFileSize,
  type DataColumn,
  type FlowEntry,
  type MenuAction,
  type PreviewFile,
} from '../ui';
import { HistoryCard, ReasonDialog, StepsCard } from '../orders/fulfillment-ui';
import local from '../orders/fulfillment.module.scss';
import {
  SERIAL_MOVEMENT_LABELS,
  WARRANTY_ACTION_LABELS,
  WARRANTY_DOCUMENT_TONE,
  WARRANTY_STATUS_TONE,
  coverageLabel,
  dispositionsFor,
  warrantyActions,
  warrantySteps,
} from './warranty.model';

type WarrantyTab = 'lines' | 'documents' | 'device' | 'files';

/**
 * Chi tiết yêu cầu bảo hành (T6-08): các bước xử lý, dòng (serial, hạn bảo hành, kiểm định, hướng xử lý, hàng thay
 * thế), chứng từ ở Kho và sổ công nợ, tài liệu thiết bị (xem trước ngay), tài liệu; cột phải thông tin, người và nhật
 * ký. Nhận hàng về kho cách ly, kiểm định, xử lý, gửi lại chứng từ, đóng.
 */
export function WarrantyDetail({
  caseId,
  onBack,
  onOpenCustomer,
  onOpenOrder,
}: {
  caseId: string;
  onBack: () => void;
  onOpenCustomer: (id: string) => void;
  onOpenOrder: (id: string) => void;
}) {
  const { capabilities, people } = useCrm();
  const [detail, setDetail] = useState<WarrantyCaseDetail>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<WarrantyTab>('lines');
  const [inspecting, setInspecting] = useState<WarrantyCaseLine>();
  const [resolving, setResolving] = useState<WarrantyCaseLine>();
  const [rejecting, setRejecting] = useState(false);
  const [history, setHistory] = useState<string>();
  const [deviceDocuments, setDeviceDocuments] = useState<WarrantyDeviceDocument[]>([]);
  const [previewIndex, setPreviewIndex] = useState<number>();
  const [fileCount, setFileCount] = useState<number>();

  const load = useCallback(
    () =>
      getWarrantyCase(caseId)
        .then((next) => {
          setDetail(next);
          setError(undefined);
        })
        .catch((cause) => setError(errorMessage(cause, 'Không tải được yêu cầu bảo hành.'))),
    [caseId],
  );

  useEffect(() => {
    void load();
  }, [load]);

  // Chỉ đọc; không có quyền Kho thì server trả danh sách rỗng và tab này ẩn đi.
  useEffect(() => {
    let active = true;
    listWarrantyDeviceDocuments(caseId)
      .then((items) => active && setDeviceDocuments(items))
      .catch(() => active && setDeviceDocuments([]));
    return () => {
      active = false;
    };
  }, [caseId]);

  async function run(work: () => Promise<WarrantyCaseDetail>, success?: string): Promise<boolean> {
    setBusy(true);
    try {
      setDetail(await work());
      if (success) toast.success(success);
      return true;
    } catch (cause) {
      toast.error(errorMessage(cause, 'Không thực hiện được thao tác.'));
      // Có thể một phần đã ghi (chứng từ "chưa gửi được"): tải lại để thấy trạng thái thật.
      void load();
      return false;
    } finally {
      setBusy(false);
    }
  }

  if (error && !detail) {
    return (
      <DetailPage>
        <DetailHeader backLabel="Bảo hành" onBack={onBack} title="Không mở được yêu cầu bảo hành" />
        <Card>
          <ErrorState message={error} onRetry={() => void load()} />
        </Card>
      </DetailPage>
    );
  }
  if (!detail) {
    return (
      <DetailPage>
        <Card>
          <LoadingState lines={6} label="Đang tải yêu cầu bảo hành" />
        </Card>
      </DetailPage>
    );
  }

  const item = detail;
  const actions = warrantyActions(item, capabilities);
  const revision = item.revision;
  const pendingDocuments = item.documents.filter((document) => document.status === 'PENDING' || document.lastError).length;

  const lineColumns: DataColumn<WarrantyCaseLine>[] = [
    { title: '#', dataIndex: 'lineNo', width: 56, ...NUMERIC_COLUMN },
    {
      title: 'Serial, mặt hàng',
      key: 'material',
      width: 260,
      sortValue: (row) => row.serial ?? row.materialName,
      render: (_: unknown, row) => (
        <span className={local.stack}>
          {row.serial ? (
            <button type="button" className={styles.linkButton} title="Xem lịch sử serial" onClick={() => setHistory(row.serial as string)}>
              <span className={styles.mono}>{row.serial}</span>
            </button>
          ) : (
            <span>
              {formatQuantity(row.quantity)} {row.unit}
            </span>
          )}
          <span className={local.sub}>
            {row.materialCode} {row.materialName}
          </span>
        </span>
      ),
    },
    {
      title: 'Hạn bảo hành',
      key: 'coverage',
      width: 260,
      sortValue: (row) => (row.coverage.expired ? -1 : row.coverage.remainingDays),
      render: (_: unknown, row) => (
        <span className={local.stack}>
          <span>
            <StatusPill tone={row.coverage.expired ? 'danger' : 'success'}>{coverageLabel(row.coverage)}</StatusPill>
          </span>
          <span className={local.sub}>
            {WARRANTY_SOURCE_LABELS[row.coverage.source]}, giao {formatDay(row.coverage.deliveredOn) || 'chưa rõ'}
          </span>
        </span>
      ),
    },
    { title: 'Đã nhận', dataIndex: 'receivedAt', width: 140, render: (value: string | null) => <DateCell value={value} withTime /> },
    {
      title: 'Kiểm định',
      dataIndex: 'inspectionResult',
      width: 180,
      sortValue: (row) => (row.inspectionResult ? WARRANTY_INSPECTION_LABELS[row.inspectionResult] : undefined),
      render: (_: unknown, row) =>
        row.inspectionResult ? (
          <span className={local.stack}>
            <span>
              <StatusPill tone={row.inspectionResult === 'PASSED' ? 'success' : 'danger'}>{WARRANTY_INSPECTION_LABELS[row.inspectionResult]}</StatusPill>
            </span>
            {row.inspectionNote ? <span className={local.sub}>{row.inspectionNote}</span> : null}
          </span>
        ) : (
          <span className={local.sub}>Chưa kiểm định</span>
        ),
    },
    {
      title: 'Hướng xử lý',
      dataIndex: 'disposition',
      width: 230,
      sortValue: (row) => (row.disposition ? WARRANTY_DISPOSITION_LABELS[row.disposition] : undefined),
      render: (_: unknown, row) =>
        row.disposition ? (
          <span className={local.stack}>
            <span>{WARRANTY_DISPOSITION_LABELS[row.disposition]}</span>
            {(row.remedy && row.remedy !== 'NONE') || row.creditAmount ? (
              <span className={local.sub}>
                {[row.remedy && row.remedy !== 'NONE' ? WARRANTY_REMEDY_LABELS[row.remedy] : null, row.creditAmount ? formatMoney(row.creditAmount) : null].filter(Boolean).join(' · ')}
              </span>
            ) : null}
          </span>
        ) : (
          <TextCell value={null} />
        ),
    },
    {
      title: 'Hàng thay thế',
      key: 'replacement',
      width: 210,
      sortValue: (row) => row.replacementSerials[0],
      render: (_: unknown, row) =>
        row.replacementSerials.length ? (
          <span className={local.stack}>
            <span className={local.serials}>{row.replacementSerials.join(', ')}</span>
            {row.replacementWarrantyUntil ? <span className={local.sub}>Bảo hành đến {formatDay(row.replacementWarrantyUntil)}</span> : null}
          </span>
        ) : row.remedy === 'REPLACE' ? (
          <span className={local.sub}>Chờ thủ kho xuất</span>
        ) : (
          <TextCell value={null} />
        ),
    },
    ...(actions.includes('inspect') || actions.includes('resolve')
      ? [
          actionsColumn<WarrantyCaseLine>(
            (row) =>
              actions.includes('inspect') ? (
                <button type="button" className={styles.rowActionPrimary} disabled={busy} onClick={() => setInspecting(row)}>
                  {row.inspectionResult ? 'Sửa kiểm định' : 'Kiểm định'}
                </button>
              ) : actions.includes('resolve') && !row.disposition ? (
                <button type="button" className={styles.rowActionPrimary} disabled={busy} onClick={() => setResolving(row)}>
                  Xử lý
                </button>
              ) : null,
            130,
          ),
        ]
      : []),
  ];

  const lineLabel = (lineId: string | null) => {
    const line = item.lines.find((entry) => entry.id === lineId);
    return line ? (line.serial ?? `Dòng ${line.lineNo}`) : 'Cả yêu cầu';
  };
  const documentColumns: DataColumn<WarrantyDocument>[] = [
    { title: 'Chứng từ', dataIndex: 'kind', width: 230, sortValue: (row) => WARRANTY_DOCUMENT_KIND_LABELS[row.kind], render: (value: WarrantyDocument['kind']) => WARRANTY_DOCUMENT_KIND_LABELS[value] },
    { title: 'Dòng', dataIndex: 'lineId', width: 140, sortValue: (row) => lineLabel(row.lineId), render: (value: string | null) => lineLabel(value) },
    {
      title: 'Trạng thái',
      dataIndex: 'status',
      width: 180,
      sortValue: (row) => WARRANTY_DOCUMENT_STATUS_LABELS[row.status],
      render: (value: WarrantyDocument['status']) => <StatusPill tone={WARRANTY_DOCUMENT_TONE[value]}>{WARRANTY_DOCUMENT_STATUS_LABELS[value]}</StatusPill>,
    },
    { title: 'Số tiền', dataIndex: 'amount', width: 140, ...NUMERIC_COLUMN, render: (value: number | null) => <MoneyCell value={value || null} /> },
    { title: 'Ghi sổ', dataIndex: 'postedAt', width: 140, render: (value: string | null) => <DateCell value={value} withTime /> },
    { title: 'Lỗi', dataIndex: 'lastError', width: 260, render: (value: string | null) => (value ? <span className={local.danger}>{value}</span> : <TextCell value={null} />) },
  ];

  const previewFiles: PreviewFile[] = deviceDocuments.map((document) => ({
    id: `${document.lineId}:${document.id}`,
    name: document.fileName,
    contentType: document.contentType,
    size: document.sizeBytes,
    // Đường dẫn của Kho hết hạn sau vài phút: lấy lại danh sách để có đường dẫn mới, lỗi thì dùng đường dẫn đang có.
    resolveUrl: () =>
      listWarrantyDeviceDocuments(caseId)
        .then((items) => items.find((entry) => entry.id === document.id && entry.lineId === document.lineId)?.downloadUrl ?? document.downloadUrl)
        .catch(() => document.downloadUrl),
  }));
  const deviceColumns: DataColumn<WarrantyDeviceDocument>[] = [
    {
      title: 'Thiết bị',
      key: 'device',
      width: 260,
      sortValue: (row) => row.materialName,
      render: (_: unknown, row) => <span className={local.stack}>{row.materialName}<span className={local.sub}>{row.materialCode}{row.serial ? ` · ${row.serial}` : ''}</span></span>,
    },
    {
      title: 'Tài liệu',
      dataIndex: 'fileName',
      width: 280,
      render: (name: string, row) => (
        <button type="button" className={local.fileButton} title="Xem trước" onClick={() => setPreviewIndex(deviceDocuments.indexOf(row))}>
          <FileText size={14} aria-hidden /> {name}
        </button>
      ),
    },
    { title: 'Dung lượng', dataIndex: 'sizeBytes', width: 110, ...NUMERIC_COLUMN, render: (value: number | null) => <TextCell value={formatFileSize(value)} /> },
    { title: 'Ghi chú', dataIndex: 'note', width: 220, render: (value: string | null) => <TextCell value={value} /> },
    { title: 'Ngày tải lên', dataIndex: 'createdAt', width: 140, render: (value: string) => <DateCell value={value} withTime /> },
  ];

  const menu: MenuAction[] = actions.includes('reject')
    ? [{ key: 'reject', label: 'Từ chối yêu cầu', icon: <XCircle size={15} />, danger: true, disabled: busy, onClick: () => setRejecting(true) }]
    : [];

  return (
    <DetailPage>
      <DetailHeader
        backLabel="Bảo hành"
        onBack={onBack}
        code={item.code}
        status={<StatusPill tone={WARRANTY_STATUS_TONE[item.status]}>{WARRANTY_STATUS_LABELS[item.status]}</StatusPill>}
        eyebrow={item.chargeable ? <StatusPill tone="warning">Có phí</StatusPill> : undefined}
        title={
          <button type="button" className={local.titleLink} title="Mở hồ sơ khách hàng" onClick={() => onOpenCustomer(item.customerId)}>
            {item.customerName}
          </button>
        }
        meta={
          <>
            <MetaItem icon={<AlertTriangle size={14} />} title="Nguyên nhân">
              {WARRANTY_CAUSE_LABELS[item.cause]}
            </MetaItem>
            <MetaItem icon={<ShoppingCart size={14} />} title="Đơn bán">
              {item.orderId ? (
                <button type="button" className={styles.linkButton} onClick={() => onOpenOrder(item.orderId as string)}>
                  Mở đơn bán
                </button>
              ) : (
                'Nhiều đơn'
              )}
            </MetaItem>
            <MetaItem icon={<PackageCheck size={14} />} title="Hàng bảo hành">
              {item.lines.length} dòng{item.serials.length ? `, ${item.serials.length} serial` : ''}
            </MetaItem>
            <MetaItem icon={<CalendarDays size={14} />} title="Tiếp nhận">
              Tiếp nhận {formatDisplayDate(item.createdAt, true)}
            </MetaItem>
          </>
        }
        actions={
          actions.some((action) => ['receive', 'reject', 'sync', 'close'].includes(action)) ? (
            <>
              {actions.includes('sync') ? (
                <Popconfirm
                  title="Gửi lại chứng từ?"
                  description="Các chứng từ đang chờ hoặc gửi lỗi được gửi lại sang Kho, Tài chính."
                  okText="Đồng ý gửi lại"
                  cancelText="Huỷ"
                  okType="primary"
                  onConfirm={() => run(() => warrantyAction(item.id, 'sync-documents', { revision }), 'Đã gửi lại chứng từ.').then(() => undefined)}
                >
                  <button type="button" className={styles.buttonGhost} disabled={busy}>
                    <RefreshCw size={14} /> Gửi lại chứng từ
                  </button>
                </Popconfirm>
              ) : null}
              <ActionMenu actions={menu} />
              {actions.includes('close') ? (
                <Popconfirm
                  title="Đóng yêu cầu bảo hành?"
                  description="Chỉ đóng được khi mọi dòng đã xử lý và mọi chứng từ đã ghi sổ."
                  okText="Đóng"
                  cancelText="Huỷ"
                  onConfirm={() => run(() => warrantyAction(item.id, 'close', { revision }), 'Đã đóng yêu cầu.').then(() => undefined)}
                >
                  <button type="button" className={styles.buttonPrimary} disabled={busy}>
                    Đóng yêu cầu
                  </button>
                </Popconfirm>
              ) : null}
              {actions.includes('receive') ? (
                <Popconfirm
                  title="Nhận hàng về kho cách ly?"
                  description="Gửi Kho yêu cầu nhập trả hàng bảo hành vào kho cách ly."
                  okText="Đồng ý nhận hàng"
                  cancelText="Huỷ"
                  okType="primary"
                  placement="bottom-end"
                  onConfirm={() =>
                    run(() => warrantyAction(item.id, 'receive', { revision }), 'Đã gửi nhập trả về kho cách ly; yêu cầu sang Đang kiểm định khi Kho ghi nhận.').then(
                      () => undefined,
                    )
                  }
                >
                  <button type="button" className={styles.buttonPrimary} disabled={busy}>
                    Nhận hàng về kho cách ly
                  </button>
                </Popconfirm>
              ) : null}
            </>
          ) : null
        }
      />

      <StepsCard steps={warrantySteps(item)} aria-label="Các bước xử lý bảo hành" />

      {pendingDocuments ? (
        <Callout tone="warning" title="Có chứng từ chưa gửi được">
          {pendingDocuments} chứng từ đang chờ hoặc gửi lỗi. Xem tab Chứng từ{actions.includes('sync') ? ', rồi bấm "Gửi lại chứng từ"' : ''}.
        </Callout>
      ) : null}

      <DetailLayout
        main={
          <>
            <TabBar<WarrantyTab>
              aria-label="Nội dung yêu cầu bảo hành"
              value={tab}
              onChange={setTab}
              tabs={[
                { id: 'lines', label: 'Hàng bảo hành', count: item.lines.length },
                { id: 'documents', label: 'Chứng từ', count: item.documents.length },
                { id: 'device', label: 'Tài liệu thiết bị', count: deviceDocuments.length, hidden: !deviceDocuments.length },
                { id: 'files', label: 'Tài liệu', count: fileCount },
              ]}
            />
            {tab === 'lines' ? (
              <Card flush aria-label="Hàng bảo hành">
                <DataTable<WarrantyCaseLine> tableId="crm.warranty.lines" aria-label="Bảng hàng bảo hành" rowKey="id" columns={lineColumns} rows={item.lines} clientSort noun="dòng" />
              </Card>
            ) : tab === 'documents' ? (
              <Card flush aria-label="Chứng từ">
                <DataTable<WarrantyDocument>
                  tableId="crm.warranty.documents"
                  aria-label="Bảng chứng từ"
                  rowKey="id"
                  columns={documentColumns}
                  rows={item.documents}
                  clientSort
                  noun="chứng từ"
                  empty={{ title: 'Chưa có chứng từ nào' }}
                />
              </Card>
            ) : tab === 'device' && deviceDocuments.length ? (
              <Card flush aria-label="Tài liệu thiết bị từ Kho" title="Tài liệu thiết bị (từ Kho)">
                <DataTable<WarrantyDeviceDocument>
                  tableId="crm.warranty.device-documents"
                  aria-label="Bảng tài liệu thiết bị"
                  rowKey="id"
                  columns={deviceColumns}
                  rows={deviceDocuments}
                  clientSort
                  onRowClick={(row) => setPreviewIndex(deviceDocuments.indexOf(row))}
                  noun="tài liệu"
                />
              </Card>
            ) : (
              <DocumentsPanel entityType="warranty_case" entityId={item.id} onCountChange={setFileCount} />
            )}
          </>
        }
        aside={
          <>
            <Card title="Thông tin">
              <InfoList columns={1}>
                <InfoItem label="Khách hàng">
                  <button type="button" className={styles.linkButton} onClick={() => onOpenCustomer(item.customerId)}>
                    {item.customerName}
                  </button>
                </InfoItem>
                <InfoItem label="Đơn bán">
                  {item.orderId ? (
                    <button type="button" className={styles.linkButton} onClick={() => onOpenOrder(item.orderId as string)}>
                      Mở đơn bán
                    </button>
                  ) : (
                    'Nhiều đơn'
                  )}
                </InfoItem>
                <InfoItem label="Nguyên nhân">{WARRANTY_CAUSE_LABELS[item.cause]}</InfoItem>
                <InfoItem label="Mô tả">{item.description ? <p className={local.prewrap}>{item.description}</p> : undefined}</InfoItem>
                <InfoItem label="Kho cách ly">{item.quarantineWarehouseCode ?? <span className={local.sub}>Chưa gửi nhập trả</span>}</InfoItem>
                {item.rejectReason ? (
                  <InfoItem label="Lý do từ chối">
                    <span className={local.danger}>{item.rejectReason}</span>
                  </InfoItem>
                ) : null}
              </InfoList>
            </Card>
            <Card title="Người phụ trách">
              <InfoList columns={1}>
                <InfoItem label="Người xử lý">
                  <PersonById people={people} userId={item.assigneeUserId} />
                </InfoItem>
                <InfoItem label="Người phụ trách đơn">
                  <PersonById people={people} userId={item.ownerUserId} />
                </InfoItem>
              </InfoList>
            </Card>
            <HistoryCard entries={item.history} actionLabels={WARRANTY_ACTION_LABELS} statusLabels={WARRANTY_STATUS_LABELS} />
          </>
        }
      />

      {inspecting ? (
        <InspectDialog
          line={inspecting}
          onClose={() => setInspecting(undefined)}
          onSave={async (result, note) => {
            if (await run(() => inspectWarrantyLine(item.id, inspecting.id, { revision, result, note }), 'Đã ghi kết quả kiểm định.')) {
              setInspecting(undefined);
            }
          }}
        />
      ) : null}
      {resolving ? (
        <ResolveDialog
          line={resolving}
          onClose={() => setResolving(undefined)}
          onSave={async (input) => {
            if (await run(() => resolveWarrantyLine(item.id, resolving.id, { revision, ...input }), 'Đã sinh chứng từ xử lý.')) {
              setResolving(undefined);
            }
          }}
        />
      ) : null}
      {rejecting ? (
        <ReasonDialog
          title="Từ chối yêu cầu bảo hành"
          subtitle={`${item.code} · ${item.customerName}`}
          label="Lý do không đủ điều kiện"
          submitLabel="Từ chối"
          danger
          onClose={() => setRejecting(false)}
          onConfirm={async (reason) => {
            if (await run(() => warrantyAction(item.id, 'reject', { revision, reason }), 'Đã từ chối yêu cầu.')) setRejecting(false);
          }}
        />
      ) : null}
      {history ? <SerialHistoryDialog serial={history} onClose={() => setHistory(undefined)} /> : null}
      {previewIndex !== undefined && previewFiles[previewIndex] ? (
        <FilePreview files={previewFiles} index={previewIndex} onIndexChange={setPreviewIndex} onClose={() => setPreviewIndex(undefined)} />
      ) : null}
    </DetailPage>
  );
}

function InspectDialog({
  line,
  onClose,
  onSave,
}: {
  line: WarrantyCaseLine;
  onClose: () => void;
  onSave: (result: WarrantyInspectionResult, note: string | null) => Promise<void>;
}) {
  const [result, setResult] = useState<string>(line.inspectionResult ?? '');
  const [note, setNote] = useState(line.inspectionNote ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const dirty = result !== (line.inspectionResult ?? '') || note !== (line.inspectionNote ?? '');
  async function save() {
    if (!result) return setError('Vui lòng chọn kết quả kiểm định.');
    setSaving(true);
    try {
      await onSave(result as WarrantyInspectionResult, note.trim() || null);
    } finally {
      setSaving(false);
    }
  }
  return (
    <CrmDialog
      open
      title="Kết quả kiểm định"
      subtitle={`${line.serial ?? line.materialCode} · ${line.materialName}`}
      submitting={saving}
      dirty={dirty}
      onClose={onClose}
      onSubmit={() => void save()}
    >
      <FormSection columns={1}>
        <FieldGroup label="Kết quả" required error={error}>
          <ChipGroup
            aria-label="Kết quả kiểm định"
            options={labelOptions(WARRANTY_INSPECTION_LABELS).map((option) => ({ value: option.value, label: option.label }))}
            value={result}
            onChange={(value) => {
              setResult(value);
              setError(undefined);
            }}
          />
        </FieldGroup>
        <Field label="Ghi chú" wide>
          <textarea className={styles.textarea} rows={3} maxLength={2000} value={note} onChange={(event) => setNote(event.target.value)} />
        </Field>
      </FormSection>
    </CrmDialog>
  );
}

function ResolveDialog({
  line,
  onClose,
  onSave,
}: {
  line: WarrantyCaseLine;
  onClose: () => void;
  onSave: (input: { disposition: WarrantyDisposition; remedy: WarrantyRemedy; replacementWarehouseCode: string | null; note: string | null }) => Promise<void>;
}) {
  const allowed = dispositionsFor(line.inspectionResult);
  const [initial] = useState(() => ({ disposition: allowed.length === 1 ? allowed[0] : '', remedy: 'NONE', warehouse: line.deliveryWarehouseCode ?? '', note: '' }));
  const [disposition, setDisposition] = useState<string>(initial.disposition);
  const [remedy, setRemedy] = useState<string>(initial.remedy);
  const [warehouse, setWarehouse] = useState(initial.warehouse);
  const [note, setNote] = useState(initial.note);
  const [saving, setSaving] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<{ disposition?: string; warehouse?: string }>({});
  const dirty = JSON.stringify({ disposition, remedy, warehouse, note }) !== JSON.stringify(initial);
  const remedies = (Object.keys(WARRANTY_REMEDY_LABELS) as WarrantyRemedy[]).filter((value) => line.orderLineId || (value !== 'REFUND' && value !== 'CREDIT'));
  async function save() {
    const errors = {
      disposition: disposition ? undefined : 'Vui lòng chọn hướng xử lý hàng nhận về.',
      warehouse: remedy === 'REPLACE' && !warehouse.trim() ? 'Vui lòng nhập kho xuất hàng thay thế.' : undefined,
    };
    setFieldErrors(errors);
    if (errors.disposition || errors.warehouse) return;
    setSaving(true);
    try {
      await onSave({
        disposition: disposition as WarrantyDisposition,
        remedy: remedy as WarrantyRemedy,
        replacementWarehouseCode: remedy === 'REPLACE' ? warehouse.trim() : null,
        note: note.trim() || null,
      });
    } finally {
      setSaving(false);
    }
  }
  return (
    <CrmDialog
      open
      title="Hướng xử lý"
      subtitle={`${line.serial ?? line.materialCode} · kiểm định ${line.inspectionResult ? WARRANTY_INSPECTION_LABELS[line.inspectionResult] : 'chưa có'}`}
      submitLabel="Sinh chứng từ"
      submitting={saving}
      dirty={dirty}
      onClose={onClose}
      onSubmit={() => void save()}
    >
      <FormSection columns={1}>
        <FieldGroup label="Hàng nhận về" required error={fieldErrors.disposition} hint={allowed.length ? undefined : 'Dòng chưa có kết quả kiểm định'}>
          <ChipGroup
            aria-label="Hàng nhận về"
            options={allowed.map((value) => ({ value, label: WARRANTY_DISPOSITION_LABELS[value] }))}
            value={disposition as WarrantyDisposition}
            onChange={(value) => {
              setDisposition(value);
              setFieldErrors((current) => ({ ...current, disposition: undefined }));
            }}
          />
        </FieldGroup>
        <Field label="Xử lý cho khách" help={line.orderLineId ? 'Hoàn tiền, giảm trừ theo giá trị dòng đơn' : undefined}>
          <SearchableSelect options={remedies.map((value) => ({ value, label: WARRANTY_REMEDY_LABELS[value] }))} value={remedy} onChange={(value) => setRemedy(value || 'NONE')} />
        </Field>
        {remedy === 'REPLACE' ? (
          <Field label="Kho xuất hàng thay thế" required help="Serial mới kế thừa hạn còn lại" error={fieldErrors.warehouse}>
            <WarehouseSelect
              value={warehouse}
              onChange={(code) => {
                setWarehouse(code ?? '');
                setFieldErrors((current) => ({ ...current, warehouse: undefined }));
              }}
              placeholder="Chọn kho xuất"
              ariaLabel="Kho xuất hàng thay thế"
            />
          </Field>
        ) : null}
        <Field label="Ghi chú" wide>
          <textarea className={styles.textarea} rows={3} maxLength={2000} value={note} onChange={(event) => setNote(event.target.value)} />
        </Field>
      </FormSection>
    </CrmDialog>
  );
}

/** Lịch sử serial (T6-07): bước kho từ Kho và các yêu cầu bảo hành có serial, xếp theo thời gian (mới nhất trên cùng). */
function SerialHistoryDialog({ serial, onClose }: { serial: string; onClose: () => void }) {
  const [history, setHistory] = useState<WarrantySerialHistory>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    loadSerialHistory(serial)
      .then(setHistory)
      .catch((cause) => setError(errorMessage(cause, 'Không tải được lịch sử serial.')));
  }, [serial]);
  const entries: (FlowEntry & { at: string })[] = history
    ? [
        ...history.movements.map((movement, index) => ({
          id: `movement-${index}`,
          at: movement.occurredAt,
          title: `${SERIAL_MOVEMENT_LABELS[movement.movementType] ?? movement.movementType}${movement.documentCode ? ` · ${movement.documentCode}` : ''}`,
          meta: [
            movement.toWarehouseCode ? `Vào kho ${movement.toWarehouseCode}` : movement.fromWarehouseCode ? `Từ kho ${movement.fromWarehouseCode}` : null,
            formatDisplayDate(movement.occurredAt, true),
          ]
            .filter(Boolean)
            .join(' · '),
          note: movement.reason ?? undefined,
          tone: 'done' as const,
        })),
        ...history.cases.map((entry) => ({
          id: `case-${entry.caseId}-${entry.role}`,
          at: entry.at,
          title: `Bảo hành ${entry.caseCode} (${entry.role === 'ORIGINAL' ? 'serial đem bảo hành' : 'serial thay thế'}): ${WARRANTY_STATUS_LABELS[entry.status]}`,
          meta: formatDisplayDate(entry.at, true),
          tone: entry.status === 'REJECTED' ? ('rejected' as const) : entry.status === 'CLOSED' || entry.status === 'RESOLVED' ? ('done' as const) : ('current' as const),
        })),
      ].sort((left, right) => (left.at < right.at ? 1 : left.at > right.at ? -1 : 0))
    : [];
  return (
    <CrmDialog open hideCancel wide title={`Lịch sử serial ${serial}`} submitLabel="Đóng" error={error} onClose={onClose} onSubmit={onClose}>
      {history ? (
        <>
          {!history.inventoryAvailable ? <Callout tone="warning">Không kết nối được Kho; chỉ hiện các yêu cầu bảo hành.</Callout> : null}
          {entries.length ? <FlowList entries={entries} aria-label={`Lịch sử serial ${serial}`} /> : <EmptyState compact title="Serial chưa có lịch sử" />}
        </>
      ) : error ? null : (
        <LoadingState lines={4} label="Đang tải lịch sử serial" />
      )}
    </CrmDialog>
  );
}
