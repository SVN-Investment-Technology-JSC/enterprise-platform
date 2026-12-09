'use client';
import { formatDate, formatDateTime as formatSharedDateTime, toast } from '@enterprise-platform/shared-ui';
import { useInventoryPermissions } from '../inventory-permissions';

import type {
  StocktakeSession,
  StocktakeLine,
  StocktakeReservationShortfall,
  StocktakeStatus,
} from '@enterprise-platform/contracts-inventory';
import type { InventoryWorkspace } from '../inventory-api';
import {
  loadStocktakes,
  loadStocktakeLines,
  createStocktakeSession,
  startStocktakeCounting,
  saveStocktakeLines,
  submitStocktakeForApproval,
  rejectStocktakeSession,
  approveAndPostStocktake,
  postStocktake,
  cancelStocktakeSession,
  loadCurrentUserId,
  loadInventorySettings,
} from '../inventory-api';
import { formatNumber } from '../inventory-labels';
import { useState, useEffect, useMemo, useRef } from 'react';
import {
  ArrowLeft,
  Plus,
  Download,
  Upload,
  Save,
  Send,
  CheckCircle2,
  History,
  AlertTriangle,
  RotateCcw,
  Sparkles,
  MapPin,
  X,
} from 'lucide-react';
import { Popconfirm, VnNumberInput, formatCurrencyVn } from '@enterprise-platform/shared-ui';
import { CreateStocktakeDialog } from './create-stocktake-dialog';
import { StocktakeLotSerialDrawer } from './stocktake-lot-serial-drawer';
import { Badge, Button, Input, Label, Textarea } from '../ui';
import { cn } from '../ui/cn';
import { DataTable, type DataColumn } from '../ui/data-table';
import { FillCard } from '../ui/fill-card';
import { FilterBar, FilterChips, FilterReset, FilterSearch, FilterSelect } from '../ui/filter-bar';

const STATUS_BADGE: Record<StocktakeStatus, { label: string; className: string }> = {
  DRAFT: { label: 'Bản nháp', className: 'border-slate-300 bg-slate-100 text-slate-600' },
  COUNTING: { label: 'Đang kiểm đếm', className: 'border-blue-200 bg-blue-50 text-blue-700' },
  PENDING_APPROVAL: { label: 'Chờ duyệt', className: 'border-yellow-200 bg-yellow-50 text-yellow-800' },
  APPROVED: { label: 'Đã duyệt', className: 'border-emerald-200 bg-emerald-50 text-emerald-700' },
  POSTED: { label: 'Đã ghi sổ', className: 'border-green-300 bg-green-50 text-green-700' },
  CANCELLED: { label: 'Đã hủy', className: 'border-red-200 bg-red-50 text-red-700' },
};

type GridFilter = 'all' | 'uncounted' | 'diff' | 'lot_serial';

/** Nhãn trạng thái đợt kiểm kê: cùng một kiểu ở danh sách và hồ sơ đợt. */
function StocktakeStatusBadge({ status }: { status: StocktakeStatus }) {
  const badge = STATUS_BADGE[status] || STATUS_BADGE.DRAFT;
  return (
    <Badge variant="outline" className={cn('h-auto border px-2 py-0.5 text-xs font-semibold', badge.className)}>
      {badge.label}
    </Badge>
  );
}

function formatCurrency(value?: number): string {
  return formatCurrencyVn(value, { showUnit: true });
}

function formatDateTime(value?: string): string {
  if (!value) return '—';
  return formatSharedDateTime(value, '—');
}

function errorMessage(err: unknown, fallback = 'Lỗi không xác định'): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

/** Số mã nêu tên trong dải cảnh báo; phần còn lại gộp thành "và n mã khác". */
const SHORTFALL_LISTED = 5;

/**
 * Cảnh báo vàng sau ghi sổ kiểm kê: điều chỉnh giảm đã trừ vào tồn thực tế nên một số giữ chỗ không còn đủ hàng.
 * Hệ thống không tự huỷ giữ chỗ; người bán xử lý (đổi, giảm hoặc huỷ giữ chỗ).
 */
export function ReservationShortfallBanner({
  shortfalls,
  onDismiss,
}: {
  shortfalls: readonly StocktakeReservationShortfall[];
  onDismiss: () => void;
}) {
  const listed = shortfalls.slice(0, SHORTFALL_LISTED);
  const rest = shortfalls.length - listed.length;
  const detail = listed
    .map((item) => {
      const codes = item.reservationCodes.length ? `, giữ chỗ ${item.reservationCodes.slice(0, 3).join(', ')}` : '';
      return `${item.materialCode} (kho ${item.warehouseCode}) thiếu ${formatNumber(item.shortfall)}${item.unit ? ` ${item.unit}` : ''}: giữ ${formatNumber(item.reserved)}, tồn thực tế ${formatNumber(item.quantity)}${codes}`;
    })
    .join('; ');
  return (
    <div
      role="status"
      className="flex flex-none items-start gap-2 border-b border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-800"
    >
      <AlertTriangle size={16} className="mt-0.5 flex-none text-amber-600" aria-hidden="true" />
      <p className="m-0 min-w-0 flex-1 break-words">
        <strong>
          Có {shortfalls.length} giữ chỗ không còn đủ hàng sau điều chỉnh:
        </strong>{' '}
        {detail}
        {rest > 0 ? ` và ${rest} mã khác` : ''}. Hệ thống không tự hủy giữ chỗ; hãy trao đổi với bộ phận bán hàng để xử lý.
      </p>
      <Button type="button" variant="ghost" size="icon" aria-label="Đóng cảnh báo giữ chỗ" title="Đóng cảnh báo" onClick={onDismiss}>
        <X size={14} />
      </Button>
    </div>
  );
}

/**
 * Người xem là người lập hoặc người gửi duyệt đợt, và cấu hình không cho tự duyệt.
 * Chỉ để ẩn nút: server vẫn chặn tự duyệt (`SELF_APPROVAL_FORBIDDEN`).
 */
export function isSelfApprovalBlocked(
  session: Pick<StocktakeSession, 'createdBy' | 'submittedBy'>,
  viewerId: string | undefined,
  allowSelfApproval: boolean,
): boolean {
  if (allowSelfApproval || !viewerId) return false;
  return session.createdBy === viewerId || session.submittedBy === viewerId;
}

export interface StocktakeHubProps {
  workspace: InventoryWorkspace;
  busy?: boolean;
  onNotice?: (msg: string) => void;
}

export function StocktakeHub({
  workspace,
  busy = false,
  onNotice,
}: StocktakeHubProps) {
  const [sessions, setSessions] = useState<StocktakeSession[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(true);
  const [selectedSessionId, setSelectedSessionId] = useState<string>();
  const [lines, setLines] = useState<StocktakeLine[]>([]);
  const [loadingLines, setLoadingLines] = useState(false);
  const [dirty, setDirty] = useState(false);

  // Filters Master list
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [warehouseFilter, setWarehouseFilter] = useState<string>('all');

  // Filter Detail Table
  const [gridSearch, setGridSearch] = useState('');
  const [gridFilter, setGridFilter] = useState<GridFilter>('all');
  const [viewChangedLocations, setViewChangedLocations] = useState(false);

  // Modals & Drawers
  const [openCreateDialog, setOpenCreateDialog] = useState(false);
  const { canCreateStocktake, canApproveStocktake } = useInventoryPermissions();
  const [drawerLine, setDrawerLine] = useState<StocktakeLine | null>(null);
  const [auditLine, setAuditLine] = useState<StocktakeLine | null>(null);

  // Custom Confirm/Input Dialog States
  const [confirmSubmitOpen, setConfirmSubmitOpen] = useState(false);
  const [rejectDialogOpen, setRejectDialogOpen] = useState(false);
  const [rejectReasonInput, setRejectReasonInput] = useState('');
  const [cancelDialogOpen, setCancelDialogOpen] = useState(false);
  const [cancelReasonInput, setCancelReasonInput] = useState('');
  const [cancelReasonError, setCancelReasonError] = useState<string>();
  const [posting, setPosting] = useState(false);
  // Giữ chỗ không còn đủ hàng sau ghi sổ kiểm kê: hiện dải cảnh báo vàng cho đến khi người dùng đóng.
  const [postWarning, setPostWarning] = useState<{ sessionId: string; shortfalls: readonly StocktakeReservationShortfall[] }>();

  // Ai đang xem và cấu hình tự duyệt: để ẩn nút duyệt với chính người lập/gửi duyệt.
  const [viewerId, setViewerId] = useState<string>();
  const [allowSelfApproval, setAllowSelfApproval] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);

  // Nạp danh sách đợt kiểm kê
  const reloadSessions = async (preferSelectedId?: string) => {
    try {
      const list = await loadStocktakes(workspace);
      setSessions(list);
      // Màn mở ở danh sách đợt; chỉ vào thẳng hồ sơ khi vừa tạo/chọn một đợt cụ thể.
      if (preferSelectedId && list.some((s) => s.id === preferSelectedId)) {
        setSelectedSessionId(preferSelectedId);
      } else if (selectedSessionId && !list.some((s) => s.id === selectedSessionId)) {
        setSelectedSessionId(undefined);
      }
    } finally {
      setLoadingSessions(false);
    }
  };

  // Về danh sách đợt; hỏi lại khi còn số đếm chưa lưu.
  const handleBackToList = () => {
    if (dirty && !window.confirm('Đợt này còn số liệu chưa lưu. Rời khỏi và bỏ các thay đổi?')) return;
    setSelectedSessionId(undefined);
    setDirty(false);
  };

  useEffect(() => {
    void reloadSessions();
  }, [workspace]);

  useEffect(() => {
    let alive = true;
    void loadCurrentUserId().then((id) => {
      if (alive) setViewerId(id);
    });
    loadInventorySettings()
      .then((settings) => {
        if (alive) setAllowSelfApproval(settings['documents.approval']?.value?.allowSelfApproval === true);
      })
      // Không đọc được cấu hình thì giữ mặc định của server: không cho tự duyệt.
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  // Nạp chi tiết các dòng khi chọn đợt
  useEffect(() => {
    if (!selectedSessionId) {
      setLines([]);
      return;
    }
    setLoadingLines(true);
    setDirty(false);
    loadStocktakeLines(selectedSessionId, workspace)
      .then((res) => {
        setLines(res);
      })
      .finally(() => {
        setLoadingLines(false);
      });
  }, [selectedSessionId, workspace]);

  const selectedSession = useMemo(
    () => sessions.find((s) => s.id === selectedSessionId),
    [sessions, selectedSessionId],
  );

  const isReadOnly =
    !canCreateStocktake ||
    !selectedSession ||
    selectedSession.status === 'POSTED' ||
    selectedSession.status === 'CANCELLED' ||
    selectedSession.status === 'PENDING_APPROVAL';

  // Lọc Master list
  const filteredSessions = useMemo(() => {
    return sessions.filter((s) => {
      if (statusFilter !== 'all' && s.status !== statusFilter) return false;
      if (warehouseFilter !== 'all' && s.warehouseCode !== warehouseFilter) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const matchCode = s.code.toLowerCase().includes(q);
        const matchTitle = s.title.toLowerCase().includes(q);
        if (!matchCode && !matchTitle) return false;
      }
      return true;
    });
  }, [sessions, statusFilter, warehouseFilter, searchQuery]);

  // Lọc Grid lines
  const filteredLines = useMemo(() => {
    return lines.filter((l) => {
      if (gridFilter === 'uncounted' && l.actualQuantity !== undefined && l.actualQuantity !== null) {
        return false;
      }
      if (gridFilter === 'diff' && l.difference === 0) {
        return false;
      }
      if (gridFilter === 'lot_serial' && !l.isLotTracked && !l.isSerialized) {
        return false;
      }
      if (gridSearch.trim()) {
        const q = gridSearch.toLowerCase();
        const matchCode = l.materialCode.toLowerCase().includes(q);
        const matchName = l.materialName.toLowerCase().includes(q);
        const matchLoc = (l.binLocation || '').toLowerCase().includes(q);
        if (!matchCode && !matchName && !matchLoc) return false;
      }
      return true;
    });
  }, [lines, gridFilter, gridSearch]);

  const locationChangedLines = useMemo(() => {
    return lines.filter(
      (l) =>
        l.status !== 'UNCOUNTED' &&
        Boolean(l.binLocation?.trim()) &&
        l.binLocation?.trim().toLowerCase() !== (l.binLocationOriginal?.trim().toLowerCase() ?? ''),
    );
  }, [lines]);

  // Handler cập nhật số lượng trực tiếp trên dòng
  const handleLineCountChange = (lineId: string, val: string) => {
    const numeric = val === '' ? undefined : Number(val);
    setLines((prev) =>
      prev.map((l) => {
        if (l.id !== lineId) return l;
        const actual = numeric;
        const diff = actual !== undefined ? actual - l.systemQuantity : 0;
        const diffVal = diff * (l.unitCost ?? 0);
        let status: StocktakeLine['status'] = 'UNCOUNTED';
        if (actual !== undefined) {
          if (diff === 0) status = 'MATCHED';
          else if (diff > 0) status = 'SURPLUS';
          else status = 'DEFICIT';
        }
        return {
          ...l,
          actualQuantity: actual,
          difference: diff,
          differenceValue: diffVal,
          status,
        };
      }),
    );
    setDirty(true);
  };

  const handleLineLocationChange = (lineId: string, binLocation: string) => {
    setLines((prev) =>
      prev.map((l) => (l.id === lineId ? { ...l, binLocation } : l)),
    );
    setDirty(true);
  };

  const handleReasonChange = (lineId: string, reason: string) => {
    setLines((prev) =>
      prev.map((l) => (l.id === lineId ? { ...l, reason } : l)),
    );
    setDirty(true);
  };

  // Lưu nháp thay đổi số đếm
  const handleSaveDraft = async () => {
    if (!selectedSessionId) return;
    try {
      const res = await saveStocktakeLines(selectedSessionId, lines);
      setSessions((prev) => prev.map((s) => (s.id === res.session.id ? res.session : s)));
      setLines(res.lines);
      setDirty(false);
      if (onNotice) onNotice('Đã lưu nháp tiến độ kiểm đếm.');
    } catch (err) {
      toast.error('Không thể lưu số đếm: ' + errorMessage(err));
    }
  };

  // Bắt đầu đếm (chụp snapshot)
  const handleStartCounting = async () => {
    if (!selectedSessionId) return;
    try {
      const res = await startStocktakeCounting(selectedSessionId, workspace);
      setSessions((prev) => prev.map((s) => (s.id === res.session.id ? res.session : s)));
      setLines(res.lines);
      if (onNotice) onNotice(`Đã chốt snapshot và chuyển đợt ${res.session.code} sang Đang kiểm đếm.`);
    } catch (err) {
      toast.error('Không thể bắt đầu kiểm đếm: ' + errorMessage(err));
    }
  };

  // Gửi duyệt - Mở dialog xác nhận nếu còn hàng chưa đếm
  const handleSubmitApproval = async () => {
    if (!selectedSessionId) return;
    if (dirty) {
      await handleSaveDraft();
    }
    const uncountedLines = lines.filter((l) => l.actualQuantity === undefined);
    if (uncountedLines.length > 0) {
      setConfirmSubmitOpen(true);
      return;
    }
    await executeSubmitApproval();
  };

  const executeSubmitApproval = async () => {
    if (!selectedSessionId) return;
    try {
      const updated = await submitStocktakeForApproval(selectedSessionId);
      setSessions((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
      setConfirmSubmitOpen(false);
      if (onNotice) onNotice(`Đã gửi trình duyệt đợt kiểm kê ${updated.code}.`);
    } catch (err) {
      toast.error('Không thể gửi trình duyệt: ' + errorMessage(err));
    }
  };

  // Trả về yêu cầu đếm lại - Mở dialog nhập lý do
  const handleOpenRejectDialog = () => {
    setRejectReasonInput('Số liệu chênh lệch cần đối soát lại thực tế');
    setRejectDialogOpen(true);
  };

  const executeRejectSession = async () => {
    if (!selectedSessionId) return;
    try {
      const updated = await rejectStocktakeSession(selectedSessionId, rejectReasonInput);
      setSessions((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
      setRejectDialogOpen(false);
      if (onNotice) onNotice(`Đã trả đợt kiểm kê ${updated.code} về trạng thái Đang kiểm đếm.`);
    } catch (err) {
      toast.error('Không thể trả đợt về đếm lại: ' + errorMessage(err));
    }
  };

  // Duyệt và ghi sổ
  const handleApproveAndPost = async (retryOnly = false) => {
    if (!selectedSessionId || posting) return;
    setPosting(true);
    try {
      // Server duyệt rồi tạo chứng từ điều chỉnh (nguồn kiểm kê) trong một transaction.
      // Đợt đã duyệt (ghi sổ lần trước lỗi) chỉ ghi sổ lại; server chống ghi lặp.
      const result = retryOnly
        ? await postStocktake(selectedSessionId)
        : await approveAndPostStocktake(selectedSessionId);
      const updated = result.session;
      setSessions((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
      // Kiểm kê ghi sổ theo tồn thực tế nên không bị giữ chỗ chặn; giữ chỗ nào không còn đủ hàng thì báo người bán xử lý.
      setPostWarning(
        result.reservationShortfalls?.length
          ? { sessionId: updated.id, shortfalls: result.reservationShortfalls }
          : undefined,
      );
      setLines(await loadStocktakeLines(selectedSessionId, workspace));
      if (onNotice) {
        onNotice(
          updated.documentCode
            ? `Đã duyệt & ghi sổ đợt kiểm kê ${updated.code}. Chứng từ điều chỉnh ${updated.documentCode} đã ghi sổ.`
            : `Đã duyệt & ghi sổ đợt kiểm kê ${updated.code}. Không có chênh lệch nên không cần điều chỉnh tồn.`,
        );
      }
    } catch (err) {
      toast.error((retryOnly ? 'Không thể ghi sổ: ' : 'Không thể duyệt và ghi sổ: ') + errorMessage(err));
      // Duyệt có thể đã xong dù ghi sổ lỗi: nạp lại để hiện đúng trạng thái và nút Ghi sổ.
      await reloadSessions(selectedSessionId).catch(() => undefined);
    } finally {
      setPosting(false);
    }
  };

  // Hủy đợt: bắt buộc nhập lý do
  const handleOpenCancelDialog = () => {
    setCancelReasonInput('');
    setCancelReasonError(undefined);
    setCancelDialogOpen(true);
  };

  const handleCancelSession = async () => {
    if (!selectedSessionId) return;
    const reason = cancelReasonInput.trim();
    if (!reason) {
      setCancelReasonError('Vui lòng nhập lý do hủy đợt kiểm kê.');
      return;
    }
    try {
      const updated = await cancelStocktakeSession(selectedSessionId, reason);
      setSessions((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
      setCancelDialogOpen(false);
      if (onNotice) onNotice(`Đã hủy đợt kiểm kê ${updated.code}.`);
    } catch (err) {
      toast.error('Không thể hủy đợt kiểm kê: ' + errorMessage(err));
    }
  };

  // Xuất file mẫu Excel kiểm kê
  const handleExportExcel = async () => {
    if (!selectedSession) return;
    const XLSX = await import('xlsx');
    const exportData = lines.map((l, idx) => ({
      'STT': idx + 1,
      'Mã vật tư': l.materialCode,
      'Tên vật tư': l.materialName,
      'ĐVT': l.unit,
      'Vị trí kệ': l.binLocation || '',
      'Tồn sổ sách': l.systemQuantity,
      'Thực đếm': l.actualQuantity ?? '',
      'Lý do chênh lệch': l.reason || '',
    }));

    const ws = XLSX.utils.json_to_sheet(exportData);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'KiemKe');
    XLSX.writeFile(wb, `Bien_Ban_Kiem_Ke_${selectedSession.code}.xlsx`);
    if (onNotice) onNotice(`Đã xuất mẫu Excel kiểm kê cho đợt ${selectedSession.code}.`);
  };

  // Nhập file Excel kiểm kê
  const handleImportExcel = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = async (evt) => {
      try {
        const XLSX = await import('xlsx');
        const bstr = evt.target?.result;
        const wb = XLSX.read(bstr, { type: 'binary' });
        const wsName = wb.SheetNames[0];
        const ws = wb.Sheets[wsName];
        const data = XLSX.utils.sheet_to_json<any>(ws);

        let matchCount = 0;
        const codeToRow = new Map<string, { actual?: number; reason?: string; binLocation?: string }>();

        data.forEach((row) => {
          const code = row['Mã vật tư'] || row['Ma vat tu'] || row['Mã VT'] || row['Code'];
          const actual = row['Thực đếm'] !== undefined ? Number(row['Thực đếm']) : undefined;
          const reason = row['Lý do chênh lệch'] || row['Ly do'] || '';
          const binLocation = row['Vị trí kệ'] || row['Vi tri ke'] || row['Vị trí'] || row['Vi tri'] || undefined;
          if (code) {
            codeToRow.set(String(code).trim().toUpperCase(), {
              actual: isNaN(actual as any) ? undefined : actual,
              reason,
              binLocation: binLocation ? String(binLocation).trim() : undefined,
            });
          }
        });

        setLines((prev) =>
          prev.map((l) => {
            const hit = codeToRow.get(l.materialCode.toUpperCase());
            if (hit && hit.actual !== undefined) {
              matchCount++;
              const actual = hit.actual;
              const diff = actual - l.systemQuantity;
              const diffVal = diff * (l.unitCost ?? 0);
              let status: StocktakeLine['status'] = 'UNCOUNTED';
              if (diff === 0) status = 'MATCHED';
              else if (diff > 0) status = 'SURPLUS';
              else status = 'DEFICIT';

              return {
                ...l,
                binLocation: hit.binLocation || l.binLocation,
                actualQuantity: actual,
                difference: diff,
                differenceValue: diffVal,
                reason: hit.reason || l.reason,
                status,
              };
            }
            return l;
          }),
        );

        setDirty(true);
        if (onNotice) onNotice(`Đã nạp số đếm từ Excel cho ${matchCount} mặt hàng.`);
      } catch (err) {
        toast.error('Không thể đọc file Excel: ' + errorMessage(err, 'Định dạng không hợp lệ'));
      } finally {
        if (fileInputRef.current) fileInputRef.current.value = '';
      }
    };
    reader.readAsBinaryString(file);
  };

  // ---- Cột bảng danh sách đợt
  const sessionColumns: DataColumn<StocktakeSession>[] = [
    {
      key: 'title',
      header: 'Đợt kiểm kê',
      width: 320,
      minWidth: 180,
      sortValue: (session) => session.title,
      render: (session) => (
        <>
          <div className="font-medium text-slate-800">{session.title}</div>
          <div className="font-mono text-xs text-slate-500">{session.code}</div>
        </>
      ),
    },
    { key: 'warehouse', header: 'Kho', width: 150, minWidth: 90, sortValue: (session) => session.warehouseName || session.warehouseCode, render: (session) => session.warehouseName || session.warehouseCode },
    { key: 'date', header: 'Ngày kiểm', width: 110, minWidth: 92, sortValue: (session) => session.stocktakeDate, render: (session) => formatDate(session.stocktakeDate, '—') },
    { key: 'leadAuditor', header: 'Người lập', width: 140, minWidth: 90, sortValue: (session) => session.leadAuditor, render: (session) => session.leadAuditor || '—' },
    { key: 'status', header: 'Trạng thái', width: 140, minWidth: 120, sortValue: (session) => STATUS_BADGE[session.status]?.label, render: (session) => <StocktakeStatusBadge status={session.status} /> },
    {
      key: 'counted',
      header: 'Đã đếm / tổng mã',
      width: 130,
      minWidth: 90,
      align: 'right',
      sortValue: (session) => session.countedItems,
      render: (session) => (session.totalItems > 0 ? <span className="tabular-nums">{session.countedItems}/{session.totalItems}</span> : <span className="text-slate-500">Chưa snapshot</span>),
    },
    {
      key: 'differenceItems',
      header: 'Mã lệch',
      width: 96,
      minWidth: 80,
      align: 'right',
      sortValue: (session) => session.differenceItems,
      render: (session) => <span className={cn('tabular-nums', session.differenceItems > 0 ? 'font-semibold text-red-700' : 'text-slate-500')}>{session.differenceItems}</span>,
    },
    {
      key: 'variance',
      header: 'Giá trị lệch',
      width: 160,
      minWidth: 124,
      align: 'right',
      sortValue: (session) => session.totalVarianceValue,
      render: (session) => (
        <span className={cn('tabular-nums', session.totalVarianceValue > 0 ? 'text-blue-700' : session.totalVarianceValue < 0 ? 'text-red-700' : 'text-slate-500')}>
          {formatCurrency(session.totalVarianceValue)}
        </span>
      ),
    },
  ];

  // ---- Cột bảng kiểm đếm (ô nhập số căn phải, chữ xuống dòng không cắt)
  const lineColumns: DataColumn<StocktakeLine>[] = [
    {
      key: 'code',
      header: 'Mã vật tư',
      width: 124,
      minWidth: 96,
      sortValue: (line) => line.materialCode,
      render: (line) => (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="break-all font-mono text-sm text-slate-800">{line.materialCode}</span>
          {line.isLotTracked ? (
            <span title="Vật tư theo dõi theo Lô" className="rounded-[3px] bg-indigo-100 px-1 py-px text-xs font-semibold text-indigo-800">
              Lô
            </span>
          ) : null}
          {line.isSerialized ? (
            <span title="Vật tư quản lý theo Sê-ri" className="rounded-[3px] bg-green-100 px-1 py-px text-xs font-semibold text-green-800">
              SN
            </span>
          ) : null}
        </div>
      ),
    },
    {
      key: 'name',
      header: 'Tên vật tư & quy cách',
      width: 240,
      minWidth: 130,
      sortValue: (line) => line.materialName,
      render: (line) => (
        <>
          <div className="text-slate-800">{line.materialName}</div>
          {line.unitCost ? <div className="text-xs text-slate-500">Đơn giá: {formatCurrency(line.unitCost)}</div> : null}
        </>
      ),
    },
    {
      key: 'bin',
      header: 'Vị trí kệ',
      width: 156,
      minWidth: 112,
      sortValue: (line) => line.binLocation,
      render: (line) => {
        const moved =
          Boolean(line.binLocation) &&
          Boolean(line.binLocationOriginal) &&
          line.binLocation?.trim().toLowerCase() !== line.binLocationOriginal?.trim().toLowerCase();
        return (
          <div className="flex flex-wrap items-center gap-1">
            {isReadOnly ? (
              <span className="break-words">{line.binLocation || '—'}</span>
            ) : (
              <Input
                type="text"
                aria-label={`Vị trí kệ của ${line.materialCode}`}
                value={line.binLocation || ''}
                placeholder="Vị trí kệ"
                onChange={(e) => handleLineLocationChange(line.id, e.target.value)}
                className="h-8 text-sm"
              />
            )}
            {moved ? (
              <span className="rounded bg-amber-100 px-1 py-0.5 text-xs font-semibold text-amber-800" title={`Gốc: ${line.binLocationOriginal}`}>
                Đổi VT
              </span>
            ) : null}
          </div>
        );
      },
    },
    {
      key: 'system',
      header: 'Tồn sổ',
      width: 96,
      minWidth: 84,
      align: 'right',
      sortValue: (line) => line.systemQuantity,
      render: (line) => <span className="tabular-nums">{formatNumber(line.systemQuantity)}</span>,
    },
    {
      key: 'actual',
      header: 'Thực đếm',
      width: 128,
      minWidth: 104,
      align: 'right',
      sortValue: (line) => line.actualQuantity,
      render: (line) =>
        isReadOnly || line.isLotTracked || line.isSerialized ? (
          line.isLotTracked || line.isSerialized ? (
            <button
              type="button"
              onClick={() => setDrawerLine(line)}
              className={cn('cursor-pointer border-0 bg-transparent p-0 text-sm font-semibold tabular-nums underline', line.actualQuantity !== undefined ? 'text-slate-900' : 'text-slate-400')}
            >
              {line.actualQuantity !== undefined ? formatNumber(line.actualQuantity) : '— Chưa đếm —'}
            </button>
          ) : (
            <span className={cn('font-semibold tabular-nums', line.actualQuantity !== undefined ? 'text-slate-900' : 'text-slate-400')}>
              {line.actualQuantity !== undefined ? formatNumber(line.actualQuantity) : '— Chưa đếm —'}
            </span>
          )
        ) : (
          <VnNumberInput
            maxDecimals={3}
            aria-label={`Thực đếm của ${line.materialCode}`}
            value={line.actualQuantity !== undefined ? String(line.actualQuantity) : ''}
            placeholder="Nhập SL"
            onChange={(value) => handleLineCountChange(line.id, value)}
            className="h-8 w-full min-w-0 rounded-md border border-slate-200 bg-white px-2 py-1 text-sm font-semibold outline-none focus-visible:border-blue-600 focus-visible:ring-2 focus-visible:ring-blue-100"
            style={{ textAlign: 'right' }}
          />
        ),
    },
    {
      key: 'difference',
      header: 'Lệch',
      width: 92,
      minWidth: 76,
      align: 'right',
      sortValue: (line) => (line.actualQuantity !== undefined ? line.difference : undefined),
      render: (line) =>
        line.actualQuantity !== undefined ? (
          <span className={cn('font-semibold tabular-nums', line.difference === 0 ? 'text-emerald-700' : line.difference > 0 ? 'text-blue-700' : 'text-red-700')}>
            {line.difference > 0 ? `+${formatNumber(line.difference)}` : formatNumber(line.difference)}
          </span>
        ) : (
          <span className="text-slate-400">—</span>
        ),
    },
    { key: 'unit', header: 'ĐVT', width: 80, minWidth: 72, sortValue: (line) => line.unit, render: (line) => line.unit },
    {
      key: 'reason',
      header: 'Lý do chênh lệch',
      width: 240,
      minWidth: 150,
      sortValue: (line) => line.reason,
      render: (line) =>
        isReadOnly ? (
          <span className="break-words">{line.reason || '—'}</span>
        ) : (
          <Input
            type="text"
            aria-label={`Lý do chênh lệch của ${line.materialCode}`}
            value={line.reason || ''}
            placeholder={line.difference !== 0 ? 'Ghi rõ lý do lệch...' : 'Ghi chú...'}
            onChange={(e) => handleReasonChange(line.id, e.target.value)}
            className={cn('h-8 text-sm', line.difference !== 0 && !line.reason && 'border-red-400')}
          />
        ),
    },
    {
      key: 'actions',
      header: 'Thao tác',
      width: 104,
      minWidth: 84,
      align: 'right',
      sortValue: false,
      render: (line) => (
        <div className="flex flex-wrap justify-end gap-1.5">
          {line.isLotTracked || line.isSerialized ? (
            <Button type="button" variant="outline" size="xs" onClick={() => setDrawerLine(line)} className="border-blue-200 bg-blue-50 font-semibold text-blue-700 hover:bg-blue-100">
              Chi tiết
            </Button>
          ) : null}
          {line.audits && line.audits.length > 0 ? (
            <Button type="button" variant="outline" size="icon-xs" onClick={() => setAuditLine(line)} className="text-slate-500" title="Xem lịch sử thay đổi số đếm" aria-label="Xem lịch sử thay đổi số đếm">
              <History size={13} />
            </Button>
          ) : null}
        </div>
      ),
    },
  ];

  // ---- Cột bảng vị trí thay đổi (hộp thoại)
  const changedLocationColumns: DataColumn<StocktakeLine>[] = [
    { key: 'code', header: 'Mã vật tư', width: 120, minWidth: 90, sortValue: (line) => line.materialCode, render: (line) => <span className="break-all font-mono text-sm text-slate-800">{line.materialCode}</span> },
    { key: 'name', header: 'Tên vật tư', width: 220, minWidth: 130, sortValue: (line) => line.materialName, render: (line) => line.materialName },
    { key: 'from', header: 'Vị trí gốc', width: 130, minWidth: 90, sortValue: (line) => line.binLocationOriginal, render: (line) => line.binLocationOriginal || <span className="italic text-slate-400">(Trống)</span> },
    { key: 'to', header: 'Vị trí mới', width: 130, minWidth: 90, sortValue: (line) => line.binLocation, render: (line) => <span className="font-semibold text-emerald-700">{line.binLocation}</span> },
    {
      key: 'sync',
      header: 'Thao tác đồng bộ',
      width: 160,
      minWidth: 110,
      sortValue: (line) => (line.binLocationOriginal ? 1 : 0),
      render: (line) => <span className="text-xs text-slate-500">{line.binLocationOriginal ? 'Cập nhật vị trí chính' : 'Gán vị trí chính mới'}</span>,
    },
  ];

  return (
    <div className="flex flex-col gap-[14px]">
      {/* Hidden file input for Excel import */}
      <input
        type="file"
        ref={fileInputRef}
        accept=".xlsx, .xls, .csv"
        className="hidden"
        onChange={handleImportExcel}
      />

      {selectedSession ? (
        /* CHI TIẾT MỘT ĐỢT: hồ sơ đợt, thao tác, chỉ số và bảng kiểm đếm trong một khung hình */
        <FillCard key="detail" minHeight={420} trigger={selectedSessionId}>
          <div className="flex flex-none flex-wrap items-start justify-between gap-3 border-b border-slate-200 px-4 py-3">
            <div className="flex min-w-0 flex-1 items-start gap-3">
              <Button type="button" variant="outline" size="icon" aria-label="Về danh sách đợt kiểm kê" title="Về danh sách đợt kiểm kê" onClick={handleBackToList}>
                <ArrowLeft size={15} />
              </Button>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="m-0 text-lg font-bold text-slate-900">{selectedSession.code}</h2>
                  <StocktakeStatusBadge status={selectedSession.status} />
                  <span className="text-sm font-semibold text-slate-600">
                    {selectedSession.warehouseName || selectedSession.warehouseCode}
                  </span>
                </div>
                <div className="mt-0.5 break-words text-sm text-slate-500">
                  {selectedSession.title} · Người lập: <strong>{selectedSession.leadAuditor}</strong>
                  {selectedSession.stocktakeDate ? (
                    <> · Ngày kiểm: <strong>{selectedSession.stocktakeDate}</strong></>
                  ) : null}
                </div>
              </div>
            </div>

            {/* Thanh thao tác của đợt */}
            <div className="flex flex-wrap items-center gap-2">
              {/* 1. Nút bắt đầu đếm nếu DRAFT */}
              {canCreateStocktake && selectedSession.status === 'DRAFT' ? (
                <Button type="button" onClick={handleStartCounting} className="font-bold">
                  <Sparkles size={14} /> Chốt snapshot &amp; Bắt đầu đếm
                </Button>
              ) : null}

              {/* 2. Lưu nháp */}
              {!isReadOnly ? (
                <Button
                  type="button"
                  variant={dirty ? 'default' : 'outline'}
                  onClick={handleSaveDraft}
                  className={cn(dirty && 'bg-amber-500 text-white hover:bg-amber-600')}
                >
                  <Save size={14} /> {dirty ? 'Lưu thay đổi *' : 'Lưu nháp'}
                </Button>
              ) : null}

              {/* 3. Xuất mẫu Excel */}
              <Button type="button" variant="outline" onClick={handleExportExcel}>
                <Download size={14} /> Xuất Excel
              </Button>

              {/* 4. Nhập Excel */}
              {!isReadOnly ? (
                <Button type="button" variant="outline" onClick={() => fileInputRef.current?.click()}>
                  <Upload size={14} /> Nhập Excel
                </Button>
              ) : null}

              {/* 5. Gửi duyệt (khi đang COUNTING) */}
              {canCreateStocktake && selectedSession.status === 'COUNTING' ? (
                <Button
                  type="button"
                  onClick={handleSubmitApproval}
                  className="bg-emerald-700 font-bold text-white hover:bg-emerald-800"
                >
                  <Send size={14} /> Gửi trình duyệt
                </Button>
              ) : null}

              {/* 6. Phê duyệt & Ghi sổ (khi PENDING_APPROVAL) */}
              {canApproveStocktake && selectedSession.status === 'PENDING_APPROVAL' ? (
                <>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={handleOpenRejectDialog}
                    className="border-amber-300 text-amber-700"
                  >
                    <RotateCcw size={14} /> Yêu cầu đếm lại
                  </Button>
                  {isSelfApprovalBlocked(selectedSession, viewerId, allowSelfApproval) ? (
                    <span className="text-sm text-slate-500">
                      Bạn đã lập hoặc gửi duyệt đợt này, cần người khác duyệt.
                    </span>
                  ) : (
                    <Popconfirm
                      title="Phê duyệt & Ghi sổ cân kho?"
                      description={
                        locationChangedLines.length > 0
                          ? `Xác nhận phê duyệt đợt kiểm kê ${selectedSession.code}. Có ${locationChangedLines.length} mặt hàng thay đổi vị trí sẽ được tự động đồng bộ vào danh mục lưu trữ của kho ${selectedSession.warehouseCode}, cùng bút toán điều chỉnh tồn kho cho ${selectedSession.differenceItems} mặt hàng có chênh lệch và khóa hồ sơ chỉ đọc.`
                          : `Xác nhận phê duyệt đợt kiểm kê ${selectedSession.code}. Hệ thống sẽ tự động tạo bút toán điều chỉnh tồn kho cho ${selectedSession.differenceItems} mặt hàng có chênh lệch và khóa hồ sơ chỉ đọc.`
                      }
                      okText="Duyệt & Ghi sổ"
                      cancelText="Hủy"
                      okType="primary"
                      placement="bottom-end"
                      onConfirm={() => handleApproveAndPost()}
                    >
                      <Button
                        type="button"
                        disabled={posting}
                        className="bg-green-700 font-bold text-white hover:bg-green-800"
                      >
                        <CheckCircle2 size={14} /> Duyệt &amp; Ghi sổ
                      </Button>
                    </Popconfirm>
                  )}
                  {locationChangedLines.length > 0 ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setViewChangedLocations(true)}
                      className="border-amber-300 text-xs font-semibold text-amber-700 hover:bg-amber-50"
                      title="Xem danh sách các mặt hàng có vị trí thực tế khác so với danh mục"
                    >
                      {locationChangedLines.length} vị trí đổi
                    </Button>
                  ) : null}
                </>
              ) : null}

              {/* 6b. Ghi sổ lại khi đợt đã duyệt mà lần ghi sổ trước lỗi */}
              {canApproveStocktake && selectedSession.status === 'APPROVED' ? (
                <Button
                  type="button"
                  disabled={posting}
                  onClick={() => void handleApproveAndPost(true)}
                  className="bg-green-700 font-bold text-white hover:bg-green-800"
                  title="Đợt đã duyệt nhưng chưa ghi sổ. Ghi sổ lại an toàn, không điều chỉnh tồn hai lần."
                >
                  <CheckCircle2 size={14} /> {posting ? 'Đang ghi sổ...' : 'Ghi sổ'}
                </Button>
              ) : null}

              {/* 7. Hủy đợt nếu chưa POSTED */}
              {canCreateStocktake && selectedSession.status !== 'POSTED' && selectedSession.status !== 'CANCELLED' ? (
                <Button
                  type="button"
                  variant="outline"
                  onClick={handleOpenCancelDialog}
                  className="border-red-300 text-red-600"
                >
                  Hủy đợt
                </Button>
              ) : null}
            </div>
          </div>

          {postWarning && postWarning.sessionId === selectedSession.id ? (
            <ReservationShortfallBanner shortfalls={postWarning.shortfalls} onDismiss={() => setPostWarning(undefined)} />
          ) : null}

          {/* Dải chỉ số tổng hợp đợt kiểm kê (một dòng) */}
          <dl className="m-0 flex flex-none flex-wrap items-baseline gap-x-6 gap-y-1 border-b border-slate-200 bg-slate-50 px-4 py-2 text-sm">
            <div className="flex items-baseline gap-1.5">
              <dt className="text-slate-500">Tổng số mã kiểm kê:</dt>
              <dd className="m-0 font-bold tabular-nums text-slate-900">{selectedSession.totalItems} mã</dd>
            </div>
            <div className="flex items-baseline gap-1.5">
              <dt className="text-slate-500">Đã hoàn tất đếm:</dt>
              <dd className="m-0 font-bold tabular-nums text-blue-700">
                {selectedSession.countedItems} / {selectedSession.totalItems}
              </dd>
            </div>
            <div className="flex items-baseline gap-1.5">
              <dt className="text-slate-500">Số mã phát hiện lệch:</dt>
              <dd className={cn('m-0 font-bold tabular-nums', selectedSession.differenceItems > 0 ? 'text-red-700' : 'text-emerald-700')}>
                {selectedSession.differenceItems} mặt hàng
              </dd>
            </div>
            <div className="flex items-baseline gap-1.5">
              <dt className="text-slate-500">Tổng giá trị chênh lệch:</dt>
              <dd
                className={cn(
                  'm-0 font-bold tabular-nums',
                  selectedSession.totalVarianceValue === 0 ? 'text-emerald-700' : selectedSession.totalVarianceValue > 0 ? 'text-blue-700' : 'text-red-700',
                )}
              >
                {formatCurrency(selectedSession.totalVarianceValue)}
              </dd>
            </div>
          </dl>

          {/* Thanh lọc bảng kiểm đếm */}
          <FilterBar>
            <FilterChips<GridFilter>
              aria-label="Lọc dòng kiểm đếm"
              value={gridFilter}
              onChange={setGridFilter}
              options={[
                { id: 'all', label: 'Tất cả', count: lines.length },
                { id: 'uncounted', label: 'Chưa đếm', count: lines.filter((l) => l.actualQuantity === undefined || l.actualQuantity === null).length },
                { id: 'diff', label: 'Có chênh lệch', count: lines.filter((l) => l.difference !== 0 && l.actualQuantity !== undefined).length },
                { id: 'lot_serial', label: 'Hàng theo Lô / Sê-ri', count: lines.filter((l) => l.isLotTracked || l.isSerialized).length },
              ]}
            />
            <FilterSearch type="text" aria-label="Tìm trong bảng kiểm đếm" placeholder="Tìm mã, tên VT, vị trí..." value={gridSearch} onChange={setGridSearch} />
            {gridFilter !== 'all' || gridSearch ? (
              <FilterReset
                onClick={() => {
                  setGridFilter('all');
                  setGridSearch('');
                }}
              />
            ) : null}
          </FilterBar>

          {/* BẢNG KIỂM ĐẾM (nhập số thực đếm ngay trên dòng) */}
          <DataTable<StocktakeLine>
            tableId="inventory.stocktake.lines"
            aria-label="Bảng kiểm đếm"
            columns={lineColumns}
            rows={filteredLines}
            rowKey={(line) => line.id}
            loading={loadingLines}
            className="min-h-0 flex-1"
            pagination={{ defaultPageSize: 20 }}
            empty={lines.length === 0 ? 'Đợt này chưa có mặt hàng kiểm kê.' : 'Không có mặt hàng nào khớp bộ lọc.'}
          />
        </FillCard>
      ) : (
        /* DANH SÁCH ĐỢT KIỂM KÊ */
        <FillCard key="list" minHeight={420}>
          <div className="flex flex-none flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-4 py-3">
            <div className="min-w-0">
              <h1 className="m-0 text-lg font-bold text-slate-900">Kiểm kê kho &amp; Đối soát số sách</h1>
              <p className="m-0 mt-0.5 text-sm text-slate-500">Bấm một đợt để xem và nhập số đếm.</p>
            </div>
            <Button type="button" onClick={() => setOpenCreateDialog(true)} disabled={!canCreateStocktake} className="font-bold">
              <Plus size={15} /> Tạo đợt
            </Button>
          </div>
          <FilterBar>
            <FilterSearch type="text" aria-label="Tìm đợt kiểm kê" placeholder="Tìm mã / tên đợt..." value={searchQuery} onChange={setSearchQuery} />
            <FilterSelect
              aria-label="Lọc theo kho"
              value={warehouseFilter}
              onChange={setWarehouseFilter}
              options={[{ value: 'all', label: 'Tất cả kho' }, ...workspace.warehouses.map((w) => ({ value: w.code, label: w.code }))]}
            />
            <FilterSelect
              aria-label="Lọc theo trạng thái"
              value={statusFilter}
              onChange={setStatusFilter}
              options={[
                { value: 'all', label: 'Tất cả trạng thái' },
                ...(Object.keys(STATUS_BADGE) as StocktakeStatus[]).map((status) => ({ value: status, label: STATUS_BADGE[status].label })),
              ]}
            />
            {statusFilter !== 'all' || warehouseFilter !== 'all' || searchQuery ? (
              <FilterReset
                onClick={() => {
                  setStatusFilter('all');
                  setWarehouseFilter('all');
                  setSearchQuery('');
                }}
              />
            ) : null}
          </FilterBar>
          <DataTable<StocktakeSession>
            tableId="inventory.stocktake.sessions"
            aria-label="Danh sách đợt kiểm kê"
            columns={sessionColumns}
            rows={filteredSessions}
            rowKey={(session) => session.id}
            onRowClick={(session) => setSelectedSessionId(session.id)}
            loading={loadingSessions}
            className="min-h-0 flex-1"
            pagination={{ defaultPageSize: 20 }}
            empty={sessions.length === 0 ? 'Chưa có đợt kiểm kê nào. Bấm "Tạo đợt" để bắt đầu.' : 'Không tìm thấy đợt kiểm kê nào phù hợp.'}
          />
        </FillCard>
      )}

      {/* Popup Form Tạo đợt kiểm kê mới */}
      {openCreateDialog && canCreateStocktake ? (
        <CreateStocktakeDialog
          workspace={workspace}
          busy={busy}
          onClose={() => setOpenCreateDialog(false)}
          onSubmit={async (input) => {
            const created = await createStocktakeSession(input, workspace);
            const { session } = await startStocktakeCounting(created.id, workspace);
            await reloadSessions(session.id);
            if (onNotice) onNotice(`Đã tạo đợt kiểm kê ${session.code} và bắt đầu kiểm đếm.`);
          }}
        />
      ) : null}

      {/* Drawer trượt bên phải kiểm đếm Lô / Sê-ri */}
      {drawerLine ? (
        <StocktakeLotSerialDrawer
          materialCode={drawerLine.materialCode}
          materialName={drawerLine.materialName}
          unit={drawerLine.unit}
          systemQuantity={drawerLine.systemQuantity}
          actualQuantity={drawerLine.actualQuantity}
          isLotTracked={drawerLine.isLotTracked}
          isSerialized={drawerLine.isSerialized}
          lotAllocations={drawerLine.lotAllocations}
          serialAllocations={drawerLine.serialAllocations}
          readOnly={isReadOnly}
          onClose={() => setDrawerLine(null)}
          onSave={(data) => {
            setLines((prev) =>
              prev.map((l) => {
                if (l.id !== drawerLine.id) return l;
                const actual = data.actualQuantity;
                const diff = actual - l.systemQuantity;
                const diffVal = diff * (l.unitCost ?? 0);
                let status: StocktakeLine['status'] = 'UNCOUNTED';
                if (diff === 0) status = 'MATCHED';
                else if (diff > 0) status = 'SURPLUS';
                else status = 'DEFICIT';

                return {
                  ...l,
                  actualQuantity: actual,
                  difference: diff,
                  differenceValue: diffVal,
                  status,
                  lotAllocations: data.lotAllocations,
                  serialAllocations: data.serialAllocations,
                };
              }),
            );
            setDirty(true);
            setDrawerLine(null);
            if (onNotice) onNotice(`Đã cập nhật số thực đếm cho ${drawerLine.materialCode}: ${data.actualQuantity} ${drawerLine.unit}.`);
          }}
        />
      ) : null}

      {/* Popup xem Lịch sử Audit log của dòng kiểm kê */}
      {auditLine ? (
        <div
          className="fixed inset-0 z-[1060] flex items-center justify-center bg-black/45 backdrop-blur-[3px]"
          role="dialog"
        >
          <div className="w-[480px] max-w-[90vw] overflow-hidden rounded-lg bg-white shadow-[0_10px_25px_rgba(0,0,0,0.2)]">
            <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-[18px] py-[14px]">
              <h3 className="m-0 text-base font-bold">Lịch sử kiểm đếm · {auditLine.materialCode}</h3>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                onClick={() => setAuditLine(null)}
                className="text-slate-500"
              >
                ✕
              </Button>
            </div>
            <div className="max-h-[350px] overflow-y-auto p-4">
              <div className="flex flex-col gap-[10px]">
                {auditLine.audits?.map((audit, idx) => (
                  <div key={idx} className="rounded-md border border-slate-200 bg-slate-50 p-[10px] text-sm">
                    <div className="flex justify-between text-slate-500">
                      <span>{audit.operator}</span>
                      <span>{formatDateTime(audit.timestamp)}</span>
                    </div>
                    <div className="my-1 text-sm font-bold text-slate-900">
                      Số đếm: {audit.newQuantity} {auditLine.unit}{' '}
                      {audit.previousQuantity !== undefined ? `(Trước đó: ${audit.previousQuantity})` : '(Lần đầu)'}
                    </div>
                    {audit.reason ? <div className="text-slate-600">Lý do: {audit.reason}</div> : null}
                  </div>
                ))}
              </div>
            </div>
            <div className="border-t border-slate-200 px-4 py-[10px] text-right">
              <Button type="button" onClick={() => setAuditLine(null)} className="font-semibold">
                Đóng
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      {/* DIALOG XÁC NHẬN GỬI TRÌNH DUYỆT (KHI CÒN HÀNG CHƯA ĐẾM) */}
      {confirmSubmitOpen ? (
        <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-[3px]">
          <div className="w-full max-w-[460px] overflow-hidden rounded-lg border border-slate-200 bg-white shadow-xl">
            <div className="flex items-center gap-[10px] border-b border-slate-100 px-5 py-4">
              <AlertTriangle size={20} color="#d97706" />
              <h3 className="m-0 text-base font-bold text-slate-900">Xác nhận gửi trình duyệt kiểm kê</h3>
            </div>
            <div className="px-5 py-4 text-sm leading-normal text-slate-700">
              Hiện còn{' '}
              <strong className="text-red-600">
                {lines.filter((l) => l.actualQuantity === undefined).length} mặt hàng
              </strong>{' '}
              chưa được kiểm đếm (chưa nhập số thực tế).
              <br />
              <br />
              Bạn có chắc chắn muốn chốt hồ sơ và gửi trình duyệt đợt kiểm kê này sang cấp Quản lý xem xét không?
            </div>
            <div className="flex justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3">
              <Button type="button" variant="outline" onClick={() => setConfirmSubmitOpen(false)}>
                Hủy / Quay lại
              </Button>
              <Button
                type="button"
                onClick={executeSubmitApproval}
                className="bg-emerald-700 font-bold text-white hover:bg-emerald-800"
              >
                Xác nhận Gửi duyệt
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      {/* DIALOG YÊU CẦU ĐẾM LẠI (REJECT SESSION) */}
      {rejectDialogOpen ? (
        <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-[3px]">
          <div className="w-full max-w-[480px] overflow-hidden rounded-lg border border-slate-200 bg-white shadow-xl">
            <div className="flex items-center gap-[10px] border-b border-slate-100 px-5 py-4">
              <RotateCcw size={20} color="#b45309" />
              <h3 className="m-0 text-base font-bold text-slate-900">Yêu cầu kiểm đếm lại</h3>
            </div>
            <div className="flex flex-col gap-[10px] px-5 py-4">
              <Label required className="text-sm">
                Lý do từ chối &amp; Yêu cầu kiểm đếm lại số liệu
              </Label>
              <Textarea
                rows={3}
                value={rejectReasonInput}
                onChange={(e) => setRejectReasonInput(e.target.value)}
                placeholder="Nhập chi tiết lý do yêu cầu kiểm đếm lại..."
              />
              <span className="text-sm text-slate-500">
                Hồ sơ đợt kiểm kê sẽ được chuyển từ <strong>Chờ duyệt</strong> trở về trạng thái <strong>Đang kiểm đếm</strong> để nhân viên sửa số liệu.
              </span>
            </div>
            <div className="flex justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3">
              <Button type="button" variant="outline" onClick={() => setRejectDialogOpen(false)}>
                Hủy
              </Button>
              <Button
                type="button"
                onClick={executeRejectSession}
                disabled={!rejectReasonInput.trim()}
                className="bg-amber-700 font-bold text-white hover:bg-amber-800"
              >
                Xác nhận Yêu cầu đếm lại
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      {/* DIALOG XEM DANH SÁCH VỊ TRÍ THAY ĐỔI */}
      {viewChangedLocations ? (
        <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-[3px]">
          <div className="flex max-h-[85vh] w-full max-w-[820px] flex-col overflow-hidden rounded-lg border border-slate-200 bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <div className="flex items-center gap-2">
                <MapPin size={18} className="text-amber-600" />
                <h3 className="m-0 text-base font-bold text-slate-900">
                  Danh sách vị trí thay đổi ({locationChangedLines.length} mặt hàng)
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setViewChangedLocations(false)}
                className="text-slate-400 hover:text-slate-600"
                aria-label="Đóng"
              >
                <X size={18} />
              </button>
            </div>
            <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-5">
              <p className="mb-3 text-xs text-slate-500">
                Khi phê duyệt đợt kiểm kê, các vị trí mới dưới đây sẽ được tự động đồng bộ vào danh mục vị trí lưu trữ của kho{' '}
                <strong>{selectedSession?.warehouseCode}</strong>.
              </p>
              <DataTable<StocktakeLine>
                tableId="inventory.stocktake.changed-locations"
                aria-label="Vị trí kệ thay đổi"
                columns={changedLocationColumns}
                rows={locationChangedLines}
                rowKey={(line) => line.id}
                className="max-h-[52vh] rounded-md border border-slate-200"
                pagination={{ defaultPageSize: 10 }}
              />
            </div>
            <div className="flex justify-end border-t border-slate-200 bg-slate-50 px-5 py-3">
              <Button type="button" onClick={() => setViewChangedLocations(false)}>
                Đóng
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      {/* DIALOG HỦY ĐỢT KIỂM KÊ (BẮT BUỘC LÝ DO) */}
      {cancelDialogOpen && selectedSession ? (
        <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-[3px]">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="stocktake-cancel-title"
            className="w-full max-w-[480px] overflow-hidden rounded-lg border border-slate-200 bg-white shadow-xl"
          >
            <div className="flex items-center gap-[10px] border-b border-slate-100 px-5 py-4">
              <AlertTriangle size={20} color="#dc2626" />
              <h3 id="stocktake-cancel-title" className="m-0 text-base font-bold text-slate-900">
                Hủy đợt kiểm kê {selectedSession.code}
              </h3>
            </div>
            <div className="flex flex-col gap-[10px] px-5 py-4">
              <Label required htmlFor="stocktake-cancel-reason" className="text-sm">
                Lý do hủy đợt
              </Label>
              <Textarea
                id="stocktake-cancel-reason"
                rows={3}
                value={cancelReasonInput}
                aria-invalid={cancelReasonError ? true : undefined}
                aria-describedby={cancelReasonError ? 'stocktake-cancel-reason-error' : undefined}
                onChange={(e) => {
                  setCancelReasonInput(e.target.value);
                  if (cancelReasonError && e.target.value.trim()) setCancelReasonError(undefined);
                }}
                placeholder="Nhập lý do hủy đợt kiểm kê..."
              />
              {cancelReasonError ? (
                <span id="stocktake-cancel-reason-error" role="alert" className="text-sm text-red-600">
                  {cancelReasonError}
                </span>
              ) : null}
              <span className="text-sm text-slate-500">
                Đợt kiểm kê sẽ chuyển sang <strong>Đã hủy</strong>, không ghi sổ và lưu lý do vào lịch sử.
              </span>
            </div>
            <div className="flex justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3">
              <Button type="button" variant="outline" onClick={() => setCancelDialogOpen(false)}>
                Đóng
              </Button>
              <Button
                type="button"
                onClick={handleCancelSession}
                className="bg-red-600 font-bold text-white hover:bg-red-700"
              >
                Xác nhận hủy đợt
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
