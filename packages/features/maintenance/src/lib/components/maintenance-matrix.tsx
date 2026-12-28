'use client';

import type {
  MaintenanceFrequency,
  MaintenanceMatrix,
  MaintenanceMatrixRow,
  MaintenancePriority,
  SaveMaintenanceMatrixRequest,
} from '@enterprise-platform/contracts-maintenance';
import { SearchableSelect, formatDate } from '@enterprise-platform/shared-ui';
import { Download, FileSpreadsheet, ListFilter, Search, Upload } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { describeError } from '../maintenance-messages';
import { uniqueMembers } from '../members';
import { isProcedureUsable, publishedProcedureOptions, selectableProcedures } from '../procedure-options';
import { describeProcedureChoice } from '../schedule-rules';
import { Button } from '../ui/button';
import { Checkbox } from '../ui/checkbox';
import { ConfirmDialog } from '../ui/confirm-dialog';
import { DataTable, type DataColumn } from '../ui/data-table';
import { Input } from '../ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover';
import { SELECT_CLASS } from '../ui/select-class';
import { sortRows, type SortState } from '../ui/sort';
import { Tip } from '../ui/tooltip';
import { useFillViewportHeight } from '../ui/use-fill-viewport';
import { cn } from '../utils';
import { MatrixAssetDrawer } from './matrix-asset-drawer';
import { MatrixBulkDialog } from './matrix-bulk-dialog';
import {
  STATUS_FILTER_LABEL,
  applyBulkPlan,
  frequencySortValue,
  localToday,
  matchesStatusFilter,
  priorityRank,
  sameDraft,
  toDraft,
  toggleFrequency,
  type BulkPlan,
  type Draft,
  type FrequencyOption,
  type MatrixStatusFilter,
} from './matrix-draft';
import { MatrixImportDialog } from './matrix-import-dialog';
import { StartDateField } from './matrix-start-date-field';
import { cycleOf } from './matrix-start-date';
import { Pill } from './occurrence-parts';
import {
  normalizeText,
  parseImportSheet,
  revalidateImportRows,
  type ImportContext,
  type MatrixImportReview,
  type MatrixImportRow,
} from './matrix-import-review';

export type { MatrixImportReview, MatrixImportRow } from './matrix-import-review';

const PRIORITY_LABEL: Record<MaintenancePriority, string> = {
  Emergency: 'Khẩn cấp',
  High: 'Cao',
  Normal: 'Thường',
  Low: 'Thấp',
};

// Ma trận là lịch định kỳ: không có mức Khẩn cấp (chỉ dành cho sự cố).
const PRIORITY_OPTIONS = (['High', 'Normal', 'Low'] as const).map((value) => ({ value, label: PRIORITY_LABEL[value] }));
const PRIORITY_FILTER_OPTIONS = [{ value: '', label: 'Mọi mức ưu tiên' }, ...PRIORITY_OPTIONS];
const STATUS_FILTER_OPTIONS = (Object.entries(STATUS_FILTER_LABEL) as [MatrixStatusFilter, string][]).map(([value, label]) => ({
  value,
  label,
}));

/**
 * Tần suất mặc định, chỉ dùng khi chưa đọc được danh mục từ cấu hình module. Admin thêm/xoá tần suất trong Cài đặt và
 * cột của ma trận dựng theo danh mục đó.
 */
const FALLBACK_FREQUENCIES: readonly FrequencyOption[] = [
  { id: 'day', label: 'Ngày' },
  { id: 'week', label: 'Tuần' },
  { id: 'month', label: 'Tháng' },
  { id: 'quarter', label: 'Quý' },
  { id: 'year', label: 'Năm' },
];

const MATRIX_IMPORT_HEADERS = ['Mã thiết bị', 'Tần suất', 'Ngày đến hạn đầu tiên', 'Mã quy trình', 'Mức ưu tiên'] as const;

const PAUSED_REASON_LABEL: Record<NonNullable<MaintenanceMatrixRow['pausedReason']>, string> = {
  PROCEDURE_ENTITLEMENT_DISABLED: 'Tạm dừng: chưa bật module Quy trình',
  PROCEDURE_DEFINITION_UNAVAILABLE: 'Tạm dừng: quy trình đã ngừng dùng, hãy chọn quy trình khác',
  ASSET_DISPOSED: 'Thiết bị đã thanh lý',
  ASSET_RESTORED: 'Thiết bị đã khôi phục, lịch còn tạm dừng',
};

const PAGE_SIZE_OPTIONS = [10, 20, 50, 100];
const PAGE_SIZE_KEY = 'maintenance.table.maintenance.matrix.board.pageSize';

/** Số dòng mỗi trang nhớ theo máy, cùng khoá với cách DataTable tự nhớ; mặc định 20. */
function loadPageSize(): number {
  try {
    const saved = Number(window.localStorage.getItem(PAGE_SIZE_KEY));
    return PAGE_SIZE_OPTIONS.includes(saved) ? saved : 20;
  } catch {
    return 20;
  }
}

function savePageSize(size: number) {
  try {
    window.localStorage.setItem(PAGE_SIZE_KEY, String(size));
  } catch {
    // Không nhớ được lựa chọn: vẫn dùng bình thường.
  }
}

interface Notice {
  readonly tone: 'success' | 'error';
  readonly text: string;
}

/** Danh sách thiết bị sẽ bị tác động, hiện trong hộp thoại xác nhận (cuộn khi dài). */
function SelectedAssetList({ rows }: { rows: readonly MaintenanceMatrixRow[] }) {
  return (
    <ul className="m-0 max-h-48 list-none overflow-y-auto rounded-md border border-border bg-slate-50 p-0">
      {rows.map((entry) => (
        <li key={entry.asset.code} className="flex items-baseline gap-2 border-b border-slate-100 px-3 py-2 text-sm last:border-b-0">
          <span className="font-mono text-[0.8125rem] font-semibold text-slate-700">{entry.asset.code}</span>
          <span className="min-w-0 break-words text-slate-900">{entry.asset.name}</span>
        </li>
      ))}
    </ul>
  );
}

export function MaintenanceMatrixBoard({
  matrix,
  canManage,
  busy,
  unitNames,
  frequencies: frequencyCatalog,
  onSave,
  onAddAsset,
  members,
  onDirtyChange,
  onRemoveAsset,
  onRunNow,
  onOpenHistory,
}: {
  matrix: MaintenanceMatrix;
  canManage: boolean;
  busy: boolean;
  /** Danh mục tần suất từ cấu hình module; bỏ trống thì dùng năm tần suất dựng sẵn. */
  frequencies?: ReadonlyArray<FrequencyOption>;
  /** Tên đơn vị phụ trách, tra theo orgUnitId của thiết bị. */
  unitNames?: ReadonlyMap<string, string>;
  /** Chỉ gồm các thiết bị đã sửa so với dữ liệu đã lưu. */
  onSave: (entries: SaveMaintenanceMatrixRequest['entries']) => void | Promise<void>;
  /** Thêm một thiết bị của Kho vào ma trận. */
  onAddAsset?: (assetCode: string) => void | Promise<void>;
  /** Danh sách người có thể giao phụ trách (thành viên tenant). */
  members?: readonly { userId: string; displayName: string }[];
  /** Báo cho màn hình cha biết đang có thay đổi chưa lưu, để cảnh báo trước khi chuyển màn. */
  onDirtyChange?: (dirty: boolean) => void;
  /** Gỡ thiết bị khỏi ma trận: lưu trữ lịch của nó, giữ lịch sử phiếu. */
  onRemoveAsset?: (assetCodes: readonly string[]) => void | Promise<void>;
  /** Tạo phiếu bảo trì ngay cho thiết bị. */
  onRunNow?: (assetCodes: readonly string[]) => void | Promise<void>;
  /** Mở lịch sử bảo trì của riêng thiết bị này. */
  onOpenHistory?: (assetCode: string) => void;
}) {
  const frequencies = useMemo<readonly FrequencyOption[]>(
    () => (frequencyCatalog?.length ? frequencyCatalog : FALLBACK_FREQUENCIES),
    [frequencyCatalog],
  );
  // Đọc phòng thủ: một phản hồi thiếu trường không được phép làm hỏng cả trang.
  const rows = useMemo(() => matrix.rows ?? [], [matrix]);
  // Mỗi người một dòng dù nơi gọi truyền danh sách có người lặp (sơ đồ tổ chức trả một dòng cho mỗi vị trí bổ nhiệm).
  const memberList = useMemo(() => uniqueMembers(members), [members]);

  const [drafts, setDrafts] = useState<Map<string, Draft>>(new Map());
  const [filterText, setFilterText] = useState('');
  const [filterUnit, setFilterUnit] = useState('');
  const [filterPriority, setFilterPriority] = useState('');
  const [filterStatus, setFilterStatus] = useState<MatrixStatusFilter>('all');
  const [sort, setSort] = useState<SortState>(null);
  const [pageSize, setPageSize] = useState<number>(loadPageSize);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [newlyAddedAssetCode, setNewlyAddedAssetCode] = useState<string>();
  const [notice, setNotice] = useState<Notice>();

  // Chọn thiết bị trong bảng để thao tác hàng loạt (Gán lịch / Bảo trì ngay / Gỡ); thao tác nặng đều hỏi lại.
  const [selectedCodes, setSelectedCodes] = useState<ReadonlySet<string>>(new Set());
  const [confirming, setConfirming] = useState<'run' | 'remove'>();
  const [bulkRunning, setBulkRunning] = useState(false);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [excelMenuOpen, setExcelMenuOpen] = useState(false);
  const [drawerCode, setDrawerCode] = useState<string>();

  // Tự tắt dấu "Vừa thêm" sau 3,5 giây.
  useEffect(() => {
    if (!newlyAddedAssetCode) return undefined;
    const timer = setTimeout(() => setNewlyAddedAssetCode(undefined), 3500);
    return () => clearTimeout(timer);
  }, [newlyAddedAssetCode]);

  // Nạp lại ma trận (thêm thiết bị, Bảo trì ngay, Gỡ...) KHÔNG được xoá thay đổi chưa lưu: hàng nào người dùng đã sửa so với
  // bản máy chủ trước đó thì giữ nguyên bản nháp; chỉ hàng chưa sửa mới lấy dữ liệu mới.
  const previousRowsRef = useRef<ReadonlyMap<string, MaintenanceMatrixRow>>(new Map());
  useEffect(() => {
    const previous = previousRowsRef.current;
    setDrafts((current) => {
      const next = new Map<string, Draft>();
      for (const row of rows) {
        const code = row.asset.code;
        const draft = current.get(code);
        const before = previous.get(code);
        const edited = draft !== undefined && before !== undefined && !sameDraft(draft, toDraft(before));
        next.set(code, edited ? draft : toDraft(row));
      }
      return next;
    });
    previousRowsRef.current = new Map(rows.map((row) => [row.asset.code, row]));
  }, [rows]);

  const draftOf = useCallback(
    (row: MaintenanceMatrixRow): Draft => drafts.get(row.asset.code) ?? toDraft(row),
    [drafts],
  );

  /** Thiết bị đã sửa so với dữ liệu đã lưu: chỉ những thiết bị này được gửi khi lưu. */
  const dirtyRows = useMemo(
    () =>
      rows.filter((row) => {
        const draft = drafts.get(row.asset.code);
        return draft ? !sameDraft(draft, toDraft(row)) : false;
      }),
    [drafts, rows],
  );
  const dirty = dirtyRows.length > 0;

  useEffect(() => {
    onDirtyChange?.(dirty);
    return () => onDirtyChange?.(false);
  }, [dirty, onDirtyChange]);

  // Đóng tab, tải lại trang khi còn thay đổi chưa lưu: hỏi lại.
  useEffect(() => {
    if (!dirty) return undefined;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const mutate = useCallback(
    (assetCode: string, change: (draft: Draft) => Draft) =>
      setDrafts((current) => {
        const row = rows.find((entry) => entry.asset.code === assetCode);
        const existing = current.get(assetCode) ?? (row ? toDraft(row) : undefined);
        if (!existing) return current;
        const next = new Map(current);
        next.set(assetCode, change(existing));
        return next;
      }),
    [rows],
  );

  const save = () => {
    // Không lưu lịch gắn quy trình đã ngừng dùng / không còn trong danh mục: lịch đó sinh phiếu ra là lỗi ngay
    // ("Không tìm thấy quy trình"). Hàng thừa hưởng quy trình cũ từ lịch trước cũng phải đổi trước khi lưu.
    for (const row of dirtyRows) {
      const draft = draftOf(row);
      if (draft.frequencies.size === 0) continue;
      const problem = describeProcedureChoice(draft.procedureDefinitionId || undefined, matrix.procedureCatalog);
      if (problem) {
        setNotice({ tone: 'error', text: `Thiết bị ${row.asset.name || row.asset.code}: ${problem}` });
        return;
      }
    }
    setNotice(undefined);
    void onSave(
      dirtyRows.map((row) => {
        const draft = draftOf(row);
        return {
          assetCode: row.asset.code,
          frequencies: [...draft.frequencies],
          startDates: Object.fromEntries(draft.startDates),
          procedureDefinitionId: draft.procedureDefinitionId || undefined,
          priority: draft.priority,
          assigneeId: draft.assigneeId || null,
          assigneeName: memberList.find((member) => member.userId === draft.assigneeId)?.displayName ?? null,
        };
      }),
    );
  };

  const discard = () =>
    setDrafts((current) => {
      const next = new Map(current);
      for (const row of dirtyRows) next.set(row.asset.code, toDraft(row));
      return next;
    });

  // ----- Lọc, sắp xếp, phân trang -----

  const assigneeOptions = useMemo(
    () => memberList.map((member) => ({ value: member.userId, label: member.displayName })),
    [memberList],
  );
  const unitName = useCallback(
    (row: MaintenanceMatrixRow) => (row.asset.orgUnitId ? (unitNames?.get(row.asset.orgUnitId) ?? '') : ''),
    [unitNames],
  );
  const unitFilterOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const row of rows) {
      if (row.asset.orgUnitId) map.set(row.asset.orgUnitId, unitNames?.get(row.asset.orgUnitId) ?? row.asset.orgUnitId);
    }
    return [{ value: '', label: 'Mọi đơn vị' }, ...[...map.entries()].map(([value, label]) => ({ value, label }))];
  }, [rows, unitNames]);
  // Chỉ bản đang công bố hiện trong ô chọn; quy trình đã ngừng dùng không hiện (hàng đang gắn nó để trống và có cảnh báo).
  const flowOptions = useMemo(() => publishedProcedureOptions(matrix.procedureCatalog), [matrix.procedureCatalog]);
  const flowSelectOptions = useMemo(() => [{ value: '', label: 'Chưa gắn quy trình' }, ...flowOptions], [flowOptions]);
  const flowLabel = useCallback(
    (id: string) => flowOptions.find((option) => option.value === id)?.label ?? '',
    [flowOptions],
  );
  const publishedFlowOptions = useMemo(
    () =>
      selectableProcedures(matrix.procedureCatalog).map((entry) => ({
        value: entry.definitionId,
        label: `${entry.code} — ${entry.name}`,
      })),
    [matrix.procedureCatalog],
  );

  const filteredRows = useMemo(() => {
    const query = normalizeText(filterText);
    return rows.filter((row) => {
      if (query && !normalizeText(row.asset.name).includes(query) && !normalizeText(row.asset.code).includes(query)) return false;
      if (filterUnit && row.asset.orgUnitId !== filterUnit) return false;
      const draft = drafts.get(row.asset.code) ?? toDraft(row);
      if (filterPriority && draft.priority !== filterPriority) return false;
      return matchesStatusFilter(row, draft, filterStatus);
    });
  }, [rows, drafts, filterText, filterUnit, filterPriority, filterStatus]);

  /** Giá trị sắp xếp của từng cột: sắp xếp trên TOÀN BỘ kết quả lọc rồi mới cắt trang. */
  const sortValues = useMemo<Record<string, (row: MaintenanceMatrixRow) => unknown>>(() => {
    const values: Record<string, (row: MaintenanceMatrixRow) => unknown> = {
      device: (row) => row.asset.name,
      unit: (row) => unitName(row),
      priority: (row) => priorityRank(draftOf(row).priority),
      assignee: (row) => memberList.find((member) => member.userId === draftOf(row).assigneeId)?.displayName ?? row.assigneeName,
      procedure: (row) => flowLabel(draftOf(row).procedureDefinitionId),
    };
    for (const entry of frequencies) {
      values[`freq:${entry.id}`] = (row) => frequencySortValue(row, draftOf(row), entry.id);
    }
    return values;
  }, [draftOf, flowLabel, frequencies, memberList, unitName]);

  const orderedRows = useMemo(() => {
    const valueOf = sort ? sortValues[sort.key] : undefined;
    const sorted = sort && valueOf ? sortRows(filteredRows, sort, valueOf) : filteredRows;
    if (!newlyAddedAssetCode) return sorted;
    // Thiết bị vừa thêm nổi lên đầu bảng vài giây để người dùng thấy ngay.
    return [...sorted].sort((a, b) => Number(b.asset.code === newlyAddedAssetCode) - Number(a.asset.code === newlyAddedAssetCode));
  }, [filteredRows, newlyAddedAssetCode, sort, sortValues]);

  const totalRecords = orderedRows.length;
  const totalPages = Math.max(1, Math.ceil(totalRecords / pageSize));
  const safeCurrentPage = Math.min(currentPage, totalPages);
  const pageRows = useMemo(
    () => orderedRows.slice((safeCurrentPage - 1) * pageSize, safeCurrentPage * pageSize),
    [orderedRows, safeCurrentPage, pageSize],
  );

  /** Chỉ tính thiết bị đang hiện theo bộ lọc: không thao tác nhầm lên dòng người dùng không thấy. */
  const selectedRows = useMemo(
    () => filteredRows.filter((entry) => selectedCodes.has(entry.asset.code)),
    [filteredRows, selectedCodes],
  );
  const allPageSelected = pageRows.length > 0 && pageRows.every((row) => selectedCodes.has(row.asset.code));
  const somePageSelected = !allPageSelected && pageRows.some((row) => selectedCodes.has(row.asset.code));
  const toggleCode = (code: string) =>
    setSelectedCodes((current) => {
      const next = new Set(current);
      if (next.has(code)) next.delete(code);
      else next.add(code);
      return next;
    });
  const selectCodes = (codes: readonly string[], checked: boolean) =>
    setSelectedCodes((current) => {
      const next = new Set(current);
      for (const code of codes) {
        if (checked) next.add(code);
        else next.delete(code);
      }
      return next;
    });

  const activeFilterCount = (filterUnit ? 1 : 0) + (filterPriority ? 1 : 0) + (filterStatus !== 'all' ? 1 : 0);
  const hasFilter = Boolean(filterText.trim()) || activeFilterCount > 0;
  const resetFilters = () => {
    setFilterText('');
    setFilterUnit('');
    setFilterPriority('');
    setFilterStatus('all');
    setCurrentPage(1);
  };

  // ----- Thao tác hàng loạt -----

  const selectedNotRunning = selectedRows.filter((row) => Object.keys(row.cells).length === 0);
  const selectedUnsaved = selectedRows.filter((row) => dirtyRows.includes(row));
  const runBulk = async () => {
    const action = confirming;
    if (!action) return;
    const handler = action === 'run' ? onRunNow : onRemoveAsset;
    if (!handler) return;
    setBulkRunning(true);
    try {
      // Một lần gọi cho cả lô: màn hình cha chạy song song có giới hạn rồi nạp lại đúng một lần.
      await handler(selectedRows.map((entry) => entry.asset.code));
      if (action === 'remove') setSelectedCodes(new Set());
    } finally {
      setBulkRunning(false);
      setConfirming(undefined);
    }
  };

  const applyBulk = (plan: BulkPlan) => {
    const targets = selectedRows;
    setDrafts((current) => {
      const next = new Map(current);
      for (const row of targets) next.set(row.asset.code, applyBulkPlan(current.get(row.asset.code) ?? toDraft(row), plan));
      return next;
    });
    setBulkOpen(false);
    setNotice({ tone: 'success', text: `Đã áp vào bảng nháp cho ${targets.length} thiết bị. Kiểm tra lại rồi bấm "Lưu thay đổi" để ghi.` });
  };

  // ----- Excel -----

  const importInputRef = useRef<HTMLInputElement>(null);
  const [importReview, setImportReviewState] = useState<MatrixImportReview | null>(null);
  // Ref giữ bản mới nhất: hai lần sửa liên tiếp trong cùng một lượt phải thấy kết quả của nhau.
  const importReviewRef = useRef<MatrixImportReview | null>(null);
  const setImportReview = (review: MatrixImportReview | null) => {
    importReviewRef.current = review;
    setImportReviewState(review);
  };
  const [importEdited, setImportEdited] = useState(false);
  const [importing, setImporting] = useState(false);
  /** Thiết bị mới từ file đang được thêm vào ma trận; áp dữ liệu nhập khi hàng của chúng xuất hiện. */
  const [pendingImport, setPendingImport] = useState<MatrixImportRow[]>([]);

  const importAssets = useMemo(() => {
    const map = new Map<string, { code: string; name: string }>();
    for (const row of rows) map.set(row.asset.code, { code: row.asset.code, name: row.asset.name });
    for (const asset of matrix.availableAssets ?? []) map.set(asset.code, { code: asset.code, name: asset.name });
    return [...map.values()];
  }, [rows, matrix.availableAssets]);
  const importAssetOptions = useMemo(
    () => importAssets.map((asset) => ({ value: asset.code, label: `${asset.code} - ${asset.name}` })),
    [importAssets],
  );
  const importProcedureOptions = useMemo(
    () => selectableProcedures(matrix.procedureCatalog).map((entry) => ({ value: entry.code, label: `${entry.code} — ${entry.name}` })),
    [matrix.procedureCatalog],
  );
  const importContext = (): ImportContext => ({
    assets: importAssets,
    frequencies,
    procedures: selectableProcedures(matrix.procedureCatalog),
    today: localToday(),
  });

  // Thư viện Excel nặng, chỉ tải khi người dùng tải mẫu hoặc chọn tệp.
  const downloadImportTemplate = async () => {
    const XLSX = await import('xlsx');
    const today = formatDate(localToday());
    const sampleRows = [
      {
        'Mã thiết bị': rows[0]?.asset.code ?? 'MBA-01',
        'Tần suất': frequencies.map((entry) => entry.label).slice(0, 2).join(', '),
        'Ngày đến hạn đầu tiên': today,
        'Mã quy trình': selectableProcedures(matrix.procedureCatalog)[0]?.code ?? '',
        'Mức ưu tiên': 'Cao',
      },
      {
        'Mã thiết bị': rows[1]?.asset.code ?? 'MC-901',
        'Tần suất': frequencies[0]?.label ?? 'Tháng',
        'Ngày đến hạn đầu tiên': today,
        'Mã quy trình': '',
        'Mức ưu tiên': 'Thường',
      },
    ];
    const sheet = XLSX.utils.json_to_sheet(sampleRows, { header: [...MATRIX_IMPORT_HEADERS] });
    const guide = XLSX.utils.aoa_to_sheet([
      ['HƯỚNG DẪN NHẬP EXCEL MA TRẬN BẢO TRÌ'],
      [''],
      ['Cột', 'Bắt buộc', 'Định dạng / Giá trị hợp lệ'],
      ['Mã thiết bị', 'Có', 'Mã thiết bị có trong Ma trận hoặc trong Kho thiết bị'],
      ['Tần suất', 'Có', `Một hoặc nhiều tần suất, cách nhau bằng dấu phẩy. Danh sách: ${frequencies.map((entry) => entry.label).join(', ')}`],
      [
        'Ngày đến hạn đầu tiên',
        'Không',
        'Định dạng DD/MM/YYYY (cũng nhận YYYY-MM-DD). Bỏ trống sẽ dùng ngày hôm nay. Phiếu đầu tiên sinh khi tới ngày này; các phiếu sau cộng một chu kỳ kể từ chính ngày đó (tuần: mỗi 7 ngày, tháng: cùng ngày trong tháng, ngày 29 đến 31 sẽ bị lệch). Chỉ áp cho chu kỳ mới bật, chu kỳ đang chạy giữ hạn hiện tại',
      ],
      ['Mã quy trình', 'Không', 'Mã quy trình đã công bố trong danh mục quy trình'],
      ['Mức ưu tiên', 'Không', 'Thấp, Thường, Cao. Bỏ trống sẽ giữ nguyên mức hiện có của thiết bị'],
    ]);
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, 'Mau_Nhap_Ma_Tran');
    XLSX.utils.book_append_sheet(book, guide, 'Huong_Dan');
    XLSX.writeFile(book, 'Mau_Nhap_Ma_Tran_Bao_Tri.xlsx');
  };

  const importMatrix = (event: React.ChangeEvent<HTMLInputElement>) => {
    const input = event.target;
    const file = input.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async (loadEvent) => {
      try {
        const XLSX = await import('xlsx');
        const workbook = XLSX.read(loadEvent.target?.result, { type: 'array' });
        const sheetName = workbook.SheetNames[0];
        if (!sheetName) {
          setNotice({ tone: 'error', text: 'File Excel trống hoặc không đúng mẫu. Hãy tải file mẫu và nhập lại theo mẫu.' });
          return;
        }
        const rawData = XLSX.utils.sheet_to_json<Record<string, unknown>>(workbook.Sheets[sheetName], { defval: '' });
        if (!rawData.length) {
          setNotice({ tone: 'error', text: 'File Excel không có dòng dữ liệu nào. Hãy điền từ dòng thứ hai, dưới hàng tiêu đề.' });
          return;
        }
        setImportEdited(false);
        setImportReview(parseImportSheet(rawData, importContext()));
      } catch (cause: unknown) {
        setNotice({ tone: 'error', text: describeError(cause, 'Không đọc được file Excel. Hãy kiểm tra file rồi chọn lại.') });
      } finally {
        input.value = '';
      }
    };
    reader.readAsArrayBuffer(file);
  };

  const patchImportRow = (index: number, patch: Partial<MatrixImportRow>) => {
    const current = importReviewRef.current;
    if (!current) return;
    const next = current.rows.map((row, position) => (position === index ? { ...row, ...patch } : row));
    setImportEdited(true);
    setImportReview(revalidateImportRows(next, importContext()));
  };

  /** Áp một dòng nhập vào bản nháp của thiết bị (thiết bị phải đã có hàng trên ma trận). */
  const applyImportRow = (entry: MatrixImportRow) =>
    mutate(entry.assetCode, (previous) => {
      const nextFrequencies = new Set(previous.frequencies);
      const nextDates = new Map(previous.startDates);
      for (const frequency of entry.frequencies) {
        if (!nextFrequencies.has(frequency)) nextDates.set(frequency, entry.startDate ?? localToday());
        nextFrequencies.add(frequency);
      }
      return {
        ...previous,
        frequencies: nextFrequencies,
        startDates: nextDates,
        priority: entry.priority ?? previous.priority,
        procedureDefinitionId: entry.procedureDefinitionId ?? previous.procedureDefinitionId,
      };
    });

  // Thiết bị mới từ file: sau khi hàng của chúng xuất hiện (đã thêm vào ma trận và nạp lại) mới áp dữ liệu nhập.
  useEffect(() => {
    if (pendingImport.length === 0) return;
    const present = new Set(rows.map((row) => row.asset.code));
    const ready = pendingImport.filter((entry) => present.has(entry.assetCode));
    if (ready.length === 0) return;
    ready.forEach(applyImportRow);
    setPendingImport((current) => current.filter((entry) => !present.has(entry.assetCode)));
  }, [rows, pendingImport]);

  const confirmImport = async () => {
    const review = importReview;
    if (!review || review.validRows.length === 0) return;
    const valid = review.validRows;
    const onMatrix = new Set(rows.map((row) => row.asset.code));
    // Thiết bị đã có trên ma trận: áp ngay. Thiết bị mới: thêm vào ma trận trước, áp khi hàng của chúng xuất hiện.
    const existing = valid.filter((entry) => onMatrix.has(entry.assetCode));
    const fresh = valid.filter((entry) => !onMatrix.has(entry.assetCode));
    existing.forEach(applyImportRow);

    if (fresh.length > 0 && onAddAsset) {
      setImporting(true);
      setPendingImport((current) => [...current, ...fresh]);
      await Promise.allSettled([...new Set(fresh.map((entry) => entry.assetCode))].map((code) => onAddAsset(code)));
      setImporting(false);
    }
    setImportReview(null);

    const loaded = fresh.length > 0 && !onAddAsset ? existing.length : valid.length;
    setNotice({
      tone: 'success',
      text: `Đã nạp ${loaded}/${valid.length} dòng vào bảng nháp${review.invalidRows.length ? `, bỏ qua ${review.invalidRows.length} dòng lỗi` : ''}. Kiểm tra lại rồi bấm "Lưu thay đổi" để ghi.`,
    });
  };

  // ----- Bảng -----

  const setPriority = (code: string, value: string) =>
    mutate(code, (draft) => ({ ...draft, priority: value as MaintenancePriority }));
  const setStartDate = (code: string, frequency: MaintenanceFrequency, value: string) =>
    mutate(code, (draft) => ({ ...draft, startDates: new Map(draft.startDates).set(frequency, value || localToday()) }));
  const locked = !canManage || busy;

  const columns: readonly DataColumn<MaintenanceMatrixRow>[] = [
    ...(canManage
      ? [
          {
            key: 'select',
            header: (
              <Checkbox
                aria-label="Chọn tất cả thiết bị trong trang"
                checked={allPageSelected}
                indeterminate={somePageSelected}
                disabled={busy || pageRows.length === 0}
                onCheckedChange={(checked) => selectCodes(pageRows.map((row) => row.asset.code), Boolean(checked))}
              />
            ),
            label: 'Chọn',
            width: 48,
            minWidth: 40,
            align: 'center' as const,
            sortValue: false as const,
            render: (row: MaintenanceMatrixRow) => (
              <Checkbox
                aria-label={`Chọn ${row.asset.name}`}
                checked={selectedCodes.has(row.asset.code)}
                disabled={busy}
                onCheckedChange={() => toggleCode(row.asset.code)}
              />
            ),
          },
        ]
      : []),
    {
      key: 'device',
      header: 'Thiết bị',
      width: 230,
      minWidth: 140,
      sortValue: sortValues['device'],
      render: (row) => {
        const unsaved = !sameDraft(draftOf(row), toDraft(row));
        return (
          <div className="flex flex-col gap-1">
            <button
              type="button"
              className="w-full cursor-pointer border-0 bg-transparent p-0 text-left"
              aria-label={`Xem chi tiết ${row.asset.name}`}
              onClick={() => setDrawerCode(row.asset.code)}
            >
              <span className="block break-words text-sm font-medium text-slate-800 hover:text-blue-700 hover:underline">{row.asset.name}</span>
              <small className="block break-words font-mono text-xs text-slate-500">{row.asset.code}</small>
              {unitName(row) ? <small className="block break-words text-xs text-slate-500">{unitName(row)}</small> : null}
            </button>
            {unsaved || newlyAddedAssetCode === row.asset.code ? (
              <span className="flex flex-wrap gap-1">
                {newlyAddedAssetCode === row.asset.code ? <Pill tone="blue">Vừa thêm</Pill> : null}
                {unsaved ? <Pill tone="amber">Chưa lưu</Pill> : null}
              </span>
            ) : null}
          </div>
        );
      },
    },
    ...frequencies.map<DataColumn<MaintenanceMatrixRow>>((entry) => ({
      key: `freq:${entry.id}`,
      header: entry.label,
      label: `chu kỳ ${entry.label}`,
      width: 108,
      minWidth: 92,
      align: 'center',
      sortValue: sortValues[`freq:${entry.id}`],
      cellClassName: 'align-top',
      render: (row) => {
        const draft = draftOf(row);
        const checked = draft.frequencies.has(entry.id);
        const due = row.cells[entry.id]?.nextDueAt;
        return (
          <div className="flex min-h-14 flex-col items-center gap-1.5">
            <Checkbox
              checked={checked}
              disabled={locked}
              aria-label={`${row.asset.name}, chu kỳ ${entry.label}`}
              onCheckedChange={() => mutate(row.asset.code, (current) => toggleFrequency(current, entry.id))}
            />
            {checked && due ? (
              <span className="text-center text-xs text-slate-500">
                Kế tiếp
                <span className="block tabular-nums text-slate-700">{formatDate(due)}</span>
              </span>
            ) : checked ? (
              <div className="w-full">
                <span className="mb-1 block text-xs font-medium leading-snug text-slate-500">Ngày đến hạn đầu tiên</span>
                <StartDateField
                  variant="cell"
                  value={draft.startDates.get(entry.id) ?? localToday()}
                  cycles={[{ label: entry.label, cycle: cycleOf(entry) }]}
                  disabled={locked}
                  ariaLabel={`Ngày đến hạn đầu tiên, ${row.asset.name}, chu kỳ ${entry.label}`}
                  onChange={(value) => setStartDate(row.asset.code, entry.id, value)}
                />
              </div>
            ) : null}
          </div>
        );
      },
    })),
    {
      key: 'priority',
      header: 'Ưu tiên',
      width: 120,
      minWidth: 104,
      sortValue: sortValues['priority'],
      render: (row) =>
        canManage ? (
          <SearchableSelect
            className={SELECT_CLASS}
            height={34}
            searchInDropdown
            hideDropdownSearch
            clearable={false}
            options={PRIORITY_OPTIONS}
            value={draftOf(row).priority}
            disabled={busy}
            onChange={(value) => setPriority(row.asset.code, value)}
          />
        ) : (
          PRIORITY_LABEL[draftOf(row).priority]
        ),
    },
    {
      key: 'assignee',
      header: 'Người phụ trách',
      width: 170,
      minWidth: 128,
      sortValue: sortValues['assignee'],
      render: (row) =>
        canManage ? (
          <SearchableSelect
            className={SELECT_CLASS}
            height={34}
            searchInDropdown
            clearable
            options={assigneeOptions}
            value={draftOf(row).assigneeId}
            placeholder="Chưa giao"
            disabled={busy}
            onChange={(value) => mutate(row.asset.code, (draft) => ({ ...draft, assigneeId: value }))}
          />
        ) : (
          row.assigneeName || <span className="text-slate-400">Chưa giao</span>
        ),
    },
    {
      key: 'procedure',
      header: 'Quy trình khi tạo phiếu',
      width: 220,
      minWidth: 140,
      sortValue: sortValues['procedure'],
      render: (row) => {
        const flowId = draftOf(row).procedureDefinitionId;
        const flowUsable = isProcedureUsable(flowId, matrix.procedureCatalog);
        return (
          <div className="flex flex-col gap-1.5">
            {canManage ? (
              <SearchableSelect
                className={SELECT_CLASS}
                height={34}
                searchInDropdown
                clearable={false}
                options={flowSelectOptions}
                value={flowUsable ? flowId : ''}
                disabled={busy}
                onChange={(value) => mutate(row.asset.code, (draft) => ({ ...draft, procedureDefinitionId: value }))}
              />
            ) : (
              flowLabel(flowId) || <span className="text-slate-400">Chưa gắn quy trình</span>
            )}
            {!flowUsable ? <span className="text-xs font-medium text-red-700">Quy trình cũ đã ngừng dùng, hãy chọn lại.</span> : null}
            {row.pausedReason ? (
              <Pill tone="amber">{PAUSED_REASON_LABEL[row.pausedReason]}</Pill>
            ) : null}
          </div>
        );
      },
    },
  ];

  const cardRef = useRef<HTMLDivElement>(null);
  useFillViewportHeight(cardRef, 420, undefined, 16);
  const drawerRow = drawerCode ? rows.find((row) => row.asset.code === drawerCode) : undefined;

  // Chỉ còn thiết bị trong Kho chưa có lịch mới thêm được; thiết bị đã nằm trên ma trận thì loại ra.
  const addAssetOptions = useMemo(() => {
    const onMatrix = new Set(rows.map((row) => row.asset.code));
    const source = matrix.availableAssets?.length ? matrix.availableAssets : [];
    return source
      .filter((asset) => !onMatrix.has(asset.code))
      .map((asset) => {
        const operating = Boolean(asset.orgUnitId || asset.parentCode);
        const status = operating ? 'Đang vận hành' : 'Tồn kho, dự trữ';
        const unit = asset.orgUnitId && unitNames?.get(asset.orgUnitId) ? ` · ${unitNames.get(asset.orgUnitId)}` : '';
        return { value: asset.code, label: `${asset.code} - ${asset.name}`, description: `${status}${unit}`, badge: status };
      });
  }, [matrix.availableAssets, rows, unitNames]);

  return (
    <section className="flex flex-col gap-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 max-w-3xl">
          <h2 className="m-0 text-xl font-bold tracking-tight text-foreground">Ma trận bảo trì</h2>
          <p className="m-0 mt-1 text-sm leading-relaxed text-muted-foreground">
            Mỗi dòng là một thiết bị, mỗi cột là một chu kỳ. Tick để bật rồi chọn "Ngày đến hạn đầu tiên" (mặc định hôm nay): phiếu đầu sinh khi tới
            ngày đó, các phiếu sau cộng đúng một chu kỳ kể từ ngày đó (tuần là 7 ngày một lần, không theo thứ Hai; tháng giữ nguyên ngày).
            Bỏ tick là tạm dừng, không xoá lịch. Sửa xong bấm Lưu thay đổi.
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Popover open={excelMenuOpen} onOpenChange={setExcelMenuOpen}>
            <PopoverTrigger render={<Button variant="outline" size="lg" className="gap-1.5 rounded-md px-3" aria-label="Excel" />}>
              <FileSpreadsheet />
              Excel
            </PopoverTrigger>
            <PopoverContent align="end" className="w-60 p-1.5">
              <div className="flex flex-col">
                <button
                  type="button"
                  className="flex cursor-pointer items-center gap-2 rounded-md border-0 bg-transparent px-2.5 py-2 text-left text-sm hover:bg-slate-100"
                  onClick={() => {
                    setExcelMenuOpen(false);
                    void downloadImportTemplate();
                  }}
                >
                  <Download className="size-4" /> Tải file mẫu
                </button>
                {canManage ? (
                  <button
                    type="button"
                    className="flex cursor-pointer items-center gap-2 rounded-md border-0 bg-transparent px-2.5 py-2 text-left text-sm hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50"
                    disabled={busy}
                    onClick={() => {
                      setExcelMenuOpen(false);
                      importInputRef.current?.click();
                    }}
                  >
                    <Upload className="size-4" /> Nhập từ file Excel
                  </button>
                ) : null}
              </div>
            </PopoverContent>
          </Popover>
          {canManage ? (
            <>
              <input ref={importInputRef} type="file" accept=".xlsx,.xls" className="hidden" aria-label="Chọn file Excel để nhập" onChange={importMatrix} />
              {dirty ? (
                <Button type="button" variant="outline" size="lg" className="rounded-md px-3" disabled={busy} onClick={discard}>
                  Bỏ thay đổi
                </Button>
              ) : null}
              <Tip content={dirty ? undefined : 'Chưa có thay đổi nào để lưu.'}>
                <span className="inline-flex">
                  <Button type="button" size="lg" className="rounded-md px-4 font-semibold" onClick={save} disabled={busy || !dirty}>
                    {busy && dirty ? 'Đang lưu…' : `Lưu thay đổi${dirty ? ` (${dirtyRows.length} thiết bị)` : ''}`}
                  </Button>
                </span>
              </Tip>
            </>
          ) : null}
        </div>
      </header>

      {notice ? (
        <div
          role={notice.tone === 'error' ? 'alert' : 'status'}
          className={cn(
            'flex items-start justify-between gap-3 rounded-md border px-3 py-2 text-sm',
            notice.tone === 'error' ? 'border-red-200 bg-red-50 text-red-800' : 'border-emerald-200 bg-emerald-50 text-emerald-800',
          )}
        >
          <span className="break-words">{notice.text}</span>
          <button type="button" className="shrink-0 cursor-pointer border-0 bg-transparent p-0 text-sm font-medium underline" onClick={() => setNotice(undefined)}>
            Đóng
          </button>
        </div>
      ) : null}

      {!matrix.assetDirectoryAvailable ? (
        <p role="status" className="m-0 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          Chưa đọc được danh mục thiết bị từ Kho, nên bảng chỉ hiện các thiết bị đã có lịch bảo trì. Tải lại trang sau ít phút; nếu vẫn vậy, báo quản trị viên kiểm tra kết nối với Kho.
        </p>
      ) : null}

      <div ref={cardRef} className="flex min-h-0 w-full flex-col overflow-hidden rounded-lg border border-border bg-white shadow-sm">
        <div className="flex flex-wrap items-center gap-2.5 border-b border-border bg-muted/40 px-4 py-3">
          <div className="relative min-w-[180px] max-w-[320px] flex-1 basis-60">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-slate-400" aria-hidden="true" />
            <Input
              type="search"
              className="h-9 rounded-md pl-8 text-sm"
              placeholder="Tìm theo tên hoặc mã thiết bị…"
              value={filterText}
              aria-label="Tìm thiết bị trên ma trận"
              onChange={(event) => {
                setFilterText(event.target.value);
                setCurrentPage(1);
              }}
            />
          </div>

          {canManage && onAddAsset ? (
            <div className="min-w-[200px] max-w-[380px] flex-[1_1_260px]">
              <SearchableSelect
                className={SELECT_CLASS}
                height={36}
                options={addAssetOptions}
                value=""
                placeholder="Thêm thiết bị từ Kho…"
                emptyText="Không còn thiết bị nào trong Kho để thêm"
                clearable={false}
                disabled={busy || addAssetOptions.length === 0}
                onChange={(value: string) => {
                  if (!value) return;
                  setNewlyAddedAssetCode(value);
                  setCurrentPage(1);
                  void onAddAsset(value);
                }}
              />
            </div>
          ) : null}

          <Popover>
            <PopoverTrigger render={<Button variant="outline" size="lg" className="gap-1.5 rounded-md px-3" aria-label="Bộ lọc" />}>
              <ListFilter />
              Bộ lọc
              {activeFilterCount > 0 ? (
                <span className="ml-0.5 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-blue-600 px-1.5 text-xs font-semibold text-white">
                  {activeFilterCount}
                </span>
              ) : null}
            </PopoverTrigger>
            <PopoverContent className="w-72">
              <div className="flex flex-col gap-3">
                <div className="flex flex-col gap-1.5">
                  <span className="text-sm font-semibold text-slate-700">Trạng thái</span>
                  <SearchableSelect
                    className={SELECT_CLASS}
                    height={36}
                    searchInDropdown
                    hideDropdownSearch
                    clearable={false}
                    options={STATUS_FILTER_OPTIONS}
                    value={filterStatus}
                    onChange={(value) => {
                      setFilterStatus((value || 'all') as MatrixStatusFilter);
                      setCurrentPage(1);
                    }}
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <span className="text-sm font-semibold text-slate-700">Đơn vị phụ trách</span>
                  <SearchableSelect
                    className={SELECT_CLASS}
                    height={36}
                    searchInDropdown
                    clearable={false}
                    options={unitFilterOptions}
                    value={filterUnit}
                    onChange={(value) => {
                      setFilterUnit(value);
                      setCurrentPage(1);
                    }}
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <span className="text-sm font-semibold text-slate-700">Mức ưu tiên</span>
                  <SearchableSelect
                    className={SELECT_CLASS}
                    height={36}
                    searchInDropdown
                    hideDropdownSearch
                    clearable={false}
                    options={PRIORITY_FILTER_OPTIONS}
                    value={filterPriority}
                    onChange={(value) => {
                      setFilterPriority(value);
                      setCurrentPage(1);
                    }}
                  />
                </div>
              </div>
            </PopoverContent>
          </Popover>

          {hasFilter ? (
            <Button type="button" variant="outline" size="lg" className="rounded-md px-3" onClick={resetFilters}>
              Xoá bộ lọc
            </Button>
          ) : null}
        </div>

        {canManage && selectedRows.length > 0 ? (
          <div role="region" aria-label="Thao tác với thiết bị đã chọn" className="flex flex-wrap items-center gap-2.5 border-b border-blue-200 bg-blue-50 px-4 py-2.5">
            <strong className="text-sm text-blue-900">Đã chọn {selectedRows.length} thiết bị</strong>
            {allPageSelected && selectedRows.length < totalRecords ? (
              <button
                type="button"
                className="cursor-pointer border-0 bg-transparent p-0 text-sm font-medium text-blue-700 underline"
                onClick={() => selectCodes(orderedRows.map((row) => row.asset.code), true)}
              >
                Chọn cả {totalRecords} thiết bị theo bộ lọc
              </button>
            ) : null}
            <div className="ml-auto flex flex-wrap items-center gap-2">
              <Button type="button" size="lg" className="rounded-md px-3" disabled={busy} onClick={() => setBulkOpen(true)}>
                Gán lịch hàng loạt
              </Button>
              <Button type="button" variant="outline" size="lg" className="rounded-md bg-white px-3" disabled={busy || !onRunNow} onClick={() => setConfirming('run')}>
                Bảo trì ngay
              </Button>
              <Button type="button" variant="destructive" size="lg" className="rounded-md px-3" disabled={busy || !onRemoveAsset} onClick={() => setConfirming('remove')}>
                Gỡ khỏi ma trận
              </Button>
              <Button type="button" variant="ghost" size="lg" className="rounded-md px-3" onClick={() => setSelectedCodes(new Set())}>
                Bỏ chọn
              </Button>
            </div>
          </div>
        ) : null}

        <DataTable
          tableId="maintenance.matrix.board"
          aria-label="Ma trận bảo trì thiết bị"
          columns={columns}
          rows={pageRows}
          rowKey={(row) => row.asset.code}
          sort={sort}
          onSortChange={(next) => {
            setSort(next);
            setCurrentPage(1);
          }}
          selectedKey={drawerCode ?? null}
          pagination={{
            controlled: {
              page: safeCurrentPage,
              pageSize,
              total: totalRecords,
              onPageChange: setCurrentPage,
              onPageSizeChange: (next) => {
                setPageSize(next);
                setCurrentPage(1);
                savePageSize(next);
              },
            },
          }}
          className="flex-1"
          empty={
            rows.length === 0
              ? canManage
                ? 'Chưa có thiết bị nào trên ma trận. Dùng ô "Thêm thiết bị từ Kho" ở thanh công cụ, hoặc nhập nhiều thiết bị cùng lúc bằng Excel.'
                : 'Chưa có thiết bị nào trên ma trận. Liên hệ người quản lý lịch bảo trì để thêm thiết bị.'
              : 'Không có thiết bị nào khớp bộ lọc. Bấm "Xoá bộ lọc" để xem lại tất cả.'
          }
        />

      </div>

      {drawerRow ? (
        <MatrixAssetDrawer
          row={drawerRow}
          unitName={unitName(drawerRow) || undefined}
          frequencies={frequencies}
          onClose={() => setDrawerCode(undefined)}
          onOpenHistory={onOpenHistory}
        />
      ) : null}

      {bulkOpen ? (
        <MatrixBulkDialog
          open
          count={selectedRows.length}
          frequencies={frequencies}
          procedureOptions={publishedFlowOptions}
          members={memberList}
          onClose={() => setBulkOpen(false)}
          onApply={applyBulk}
        />
      ) : null}

      {importReview ? (
        <MatrixImportDialog
          review={importReview}
          edited={importEdited}
          assetOptions={importAssetOptions}
          frequencies={frequencies}
          procedureOptions={importProcedureOptions}
          busy={importing}
          onPatchRow={patchImportRow}
          onClose={() => setImportReview(null)}
          onConfirm={() => void confirmImport()}
        />
      ) : null}

      <ConfirmDialog
        open={confirming === 'run'}
        onOpenChange={(open) => setConfirming(open ? 'run' : undefined)}
        title={`Tạo phiếu bảo trì ngay cho ${selectedRows.length} thiết bị?`}
        description="Hệ thống sinh phiếu cho các chu kỳ đang chạy của thiết bị đã chọn ngay bây giờ, không chờ tới hạn. Hạn kế tiếp của lịch được dời theo tần suất."
        confirmText="Tạo phiếu"
        busy={bulkRunning}
        onConfirm={() => void runBulk()}
      >
        {selectedUnsaved.length > 0 ? (
          <p role="alert" className="m-0 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
            {selectedUnsaved.length} thiết bị có thay đổi chưa lưu, chu kỳ vừa tick chưa được tính. Hãy Lưu thay đổi trước nếu cần.
          </p>
        ) : null}
        {selectedNotRunning.length > 0 ? (
          <p role="alert" className="m-0 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
            {selectedNotRunning.length} thiết bị chưa có chu kỳ nào đang chạy nên sẽ báo lỗi, không sinh phiếu.
          </p>
        ) : null}
        <SelectedAssetList rows={selectedRows} />
      </ConfirmDialog>
      <ConfirmDialog
        open={confirming === 'remove'}
        onOpenChange={(open) => setConfirming(open ? 'remove' : undefined)}
        title={`Gỡ ${selectedRows.length} thiết bị khỏi ma trận?`}
        description="Thiết bị bị gỡ khỏi ma trận và ngừng sinh phiếu định kỳ. Phiếu và tệp đã có vẫn giữ trong mục Lịch sử; cần thì thêm lại thiết bị từ Kho."
        confirmText="Gỡ thiết bị"
        destructive
        busy={bulkRunning}
        onConfirm={() => void runBulk()}
      >
        <SelectedAssetList rows={selectedRows} />
      </ConfirmDialog>
    </section>
  );
}
