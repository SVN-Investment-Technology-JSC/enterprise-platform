'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Columns3, Download, Plus, Search, SlidersHorizontal } from 'lucide-react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import type { HrmSalaryColumnConfig, HrmSalaryTableMeta, HrmSalaryTableRow } from '@enterprise-platform/contracts-hrm';
import { SearchableSelect, parseVnNumber } from '@enterprise-platform/shared-ui';
import { downloadXlsx } from '../hrm-xlsx';
import { useHrmPermissions } from '../hrm-permissions';
import { localToday, salaryApi } from '../hrm-salary-api';
import { allowanceValue } from '../salary-table-model';
import {
  DEFAULT_SALARY_FILTERS,
  EMPLOYMENT_STATUS_LABELS,
  HIDDEN_COLUMNS_KEY,
  buildGridColumns,
  filterSalaryRows,
  positionOptions,
  readHiddenColumns,
  salaryExportRows,
  salaryTotals,
  sortSalaryRows,
  type GridSort,
  type SalaryFilters,
} from '../salary-table-model';
import { salaryFromPercent } from '../salary-raise';
import { Button } from '../ui/button';
import { DatePickerInput } from '../ui/date-picker-input';
import { EmployeeSalaryRecord } from '../ui/employee-salary-record';
import { PageTitle } from '../ui/page-title';
import { SalaryBulkDialog, type BulkOp } from '../ui/salary-bulk-dialog';
import { PayItemDialog } from '../ui/pay-policy/catalog-dialogs';
import { SalaryChangeDialog } from '../ui/salary-change-dialog';
import { SalaryColumnsDialog } from '../ui/salary-columns-dialog';
import { SalaryGrid, cellKey, type CellState } from '../ui/salary-grid';
import { InfoNote } from '../ui/settings-kit';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '../ui/sheet';
import { toast } from '../ui/toast';

const ALL = '';
const STATUS_OPTIONS = [
  { value: 'ACTIVE', label: 'Đang làm việc' },
  { value: 'ALL', label: 'Tất cả trạng thái' },
  ...Object.entries(EMPLOYMENT_STATUS_LABELS).map(([value, label]) => ({ value, label })),
];
const TYPE_OPTIONS = [
  { value: ALL, label: 'Mọi loại lương' },
  { value: 'GROSS', label: 'Gross' },
  { value: 'NET', label: 'Net' },
  { value: 'NONE', label: 'Chưa có lương' },
];
const SALARY_REASON = 'Cập nhật trên bảng mức lương';

interface Notice {
  readonly text: string;
  readonly undo?: () => Promise<void>;
}

/**
 * Tiền lương → Mức lương nhân viên: một lưới nhân viên x cột (lương cơ bản, từng phụ cấp, tổng, bảo hiểm, người phụ thuộc, hiệu lực).
 * Gõ số thẳng vào ô lương cơ bản và ô phụ cấp: phụ cấp đi vào tính lương như một ngoại lệ cấp nhân viên của chính sách lương,
 * lương cơ bản đi qua luồng Thay đổi lương (có ngày hiệu lực, lịch sử, huỷ được). Bấm một dòng để mở Hồ sơ lương.
 * `?employee=<id>` mở thẳng hồ sơ.
 */
export default function SalaryOverviewScreen() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const { can } = useHrmPermissions();
  const canManage = can('hrm.salary.manage');
  const canConfigure = can('hrm.payroll.configure');
  const canExport = can('hrm.salary.export');
  const canAddItem = can('hrm.payroll.policy.manage');
  const [rows, setRows] = useState<HrmSalaryTableRow[]>([]);
  const [meta, setMeta] = useState<HrmSalaryTableMeta | null>(null);
  const [config, setConfig] = useState<HrmSalaryColumnConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [filters, setFilters] = useState<SalaryFilters>(DEFAULT_SALARY_FILTERS);
  const [sort, setSort] = useState<GridSort | null>(null);
  const [hidden, setHidden] = useState<string[]>([]);
  const [menuOpen, setMenuOpen] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [cells, setCells] = useState<Map<string, CellState>>(new Map());
  const [effective, setEffective] = useState(localToday());
  const [notice, setNotice] = useState<Notice | null>(null);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [itemOpen, setItemOpen] = useState(false);
  const [changeFor, setChangeFor] = useState<HrmSalaryTableRow | null>(null);
  const [openName, setOpenName] = useState('');
  const menuRef = useRef<HTMLDivElement>(null);
  const openId = params?.get('employee') ?? '';

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const result = await salaryApi.table();
      setRows(result.data ?? []);
      setMeta(result.meta);
      setConfig(result.meta.columns);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Không tải được danh sách mức lương');
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    try {
      // Màn hẹp, chưa từng chọn cột: ẩn Phòng ban, Chức danh (đã có bộ lọc) để cột tiền hiện ngay.
      if (window.localStorage.getItem(HIDDEN_COLUMNS_KEY) === null) setHidden(window.innerWidth < 1100 ? ['dept', 'position'] : []);
      else setHidden(readHiddenColumns(window.localStorage));
    } catch {
      /* không có localStorage thì hiện đủ cột */
    }
  }, []);
  useEffect(() => {
    if (!menuOpen) return;
    const close = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [menuOpen]);

  const allColumns = useMemo(() => buildGridColumns(config?.columns ?? []), [config]);
  const columns = useMemo(() => allColumns.filter((c) => c.pinned || !hidden.includes(c.id)), [allColumns, hidden]);
  const visible = useMemo(() => sortSalaryRows(filterSalaryRows(rows, filters), columns, sort), [rows, filters, columns, sort]);
  const totals = useMemo(() => salaryTotals(visible, columns), [visible, columns]);
  const byId = useMemo(() => new Map(rows.map((r) => [r.employeeId, r])), [rows]);
  const policyMode = meta?.policyMode ?? false;
  const hasAllowanceColumn = columns.some((c) => c.edit?.kind === 'allowance');

  const toggleColumn = (id: string) => {
    const next = hidden.includes(id) ? hidden.filter((x) => x !== id) : [...hidden, id];
    setHidden(next);
    try {
      window.localStorage.setItem(HIDDEN_COLUMNS_KEY, JSON.stringify(next));
    } catch {
      /* không lưu được lựa chọn thì chỉ áp dụng lần này */
    }
  };

  // ---- Sửa ngay trên bảng ----
  const currentText = (row: HrmSalaryTableRow, colId: string): string => {
    const col = allColumns.find((c) => c.id === colId);
    if (col?.edit?.kind === 'base') return row.current ? String(row.current.baseSalary) : '';
    if (col?.edit?.kind === 'allowance') {
      const payItemId = col.edit.payItemId;
      const v = allowanceValue(row.allowances.find((a) => a.payItemId === payItemId));
      return v === null ? '' : String(v);
    }
    return '';
  };
  const setCell = (key: string, state: CellState | null) =>
    setCells((m) => {
      const next = new Map(m);
      if (state) next.set(key, state);
      else next.delete(key);
      return next;
    });
  const onDraft = (row: HrmSalaryTableRow, col: { id: string }, value: string) => {
    const key = cellKey(row.employeeId, col.id);
    if (value === currentText(row, col.id)) setCell(key, null);
    else setCell(key, { draft: value, status: 'dirty' });
  };

  const save = useCallback(
    async (keys: string[], dateOverride?: string, state?: ReadonlyMap<string, CellState>) => {
      const date = dateOverride ?? effective;
      if (!date) {
        toast.error('Chọn ngày áp dụng.');
        return;
      }
      const allowance: { key: string; employeeId: string; payItemId: string; amount: number | null; previous: number | null }[] = [];
      const base: { key: string; row: HrmSalaryTableRow; amount: number }[] = [];
      const errors = new Map<string, string>();
      for (const key of keys) {
        const draft = (state ?? cells).get(key);
        const [employeeId, colId] = key.split('|');
        const row = byId.get(employeeId);
        const col = allColumns.find((c) => c.id === colId);
        if (!draft || !row || !col?.edit) continue;
        const amount = draft.draft === '' ? null : Number(draft.draft);
        if (col.edit.kind === 'base') {
          if (amount === null || !Number.isFinite(amount) || amount < 0) errors.set(key, 'Nhập mức lương.');
          else base.push({ key, row, amount });
        } else {
          const payItemId = col.edit.payItemId;
          const was = row.allowances.find((a) => a.payItemId === payItemId);
          allowance.push({ key, employeeId, payItemId, amount, previous: was?.own ? allowanceValue(was) : null });
        }
      }
      setCells((m) => {
        const next = new Map(m);
        for (const key of keys) {
          const s = next.get(key);
          if (s) next.set(key, errors.has(key) ? { ...s, status: 'error', error: errors.get(key) } : { ...s, status: 'saving', error: undefined });
        }
        return next;
      });
      const done = new Set<string>();
      const undoAllowance: { employeeId: string; payItemId: string; amount: number | null }[] = [];
      const undoSalary: string[] = [];
      try {
        if (allowance.length) {
          const { data } = await salaryApi.saveAllowances(date, allowance.map(({ employeeId, payItemId, amount }) => ({ employeeId, payItemId, amount })));
          for (const item of allowance) {
            const result = data.find((r) => r.employeeId === item.employeeId && r.payItemId === item.payItemId);
            if (result && result.status !== 'FAILED') {
              done.add(item.key);
              if (result.status === 'SAVED') undoAllowance.push({ employeeId: item.employeeId, payItemId: item.payItemId, amount: item.previous });
            } else errors.set(item.key, result?.message ?? 'Không lưu được.');
          }
        }
      } catch (e) {
        for (const item of allowance) errors.set(item.key, e instanceof Error ? e.message : 'Không lưu được.');
      }
      for (const item of base) {
        try {
          const created = await salaryApi.create(item.row.employeeId, {
            salaryType: item.row.current?.salaryType === 'NET' ? 'NET' : 'GROSS',
            baseSalary: item.amount,
            currency: 'VND',
            effectiveFrom: date,
            changeReason: SALARY_REASON,
          });
          done.add(item.key);
          undoSalary.push(created.data.id);
        } catch (e) {
          errors.set(item.key, e instanceof Error ? e.message : 'Không lưu được.');
        }
      }
      setCells((m) => {
        const next = new Map(m);
        for (const key of keys) {
          if (done.has(key)) next.delete(key);
          else {
            const s = next.get(key);
            if (s) next.set(key, { ...s, status: 'error', error: errors.get(key) ?? 'Không lưu được.' });
          }
        }
        return next;
      });
      await load(true);
      if (done.size) {
        setNotice({
          text: `Đã lưu ${done.size} ô, áp dụng từ ${date.split('-').reverse().join('/')}.${errors.size ? ` ${errors.size} ô lỗi.` : ''}`,
          undo: async () => {
            if (undoAllowance.length) await salaryApi.saveAllowances(date, undoAllowance);
            for (const id of undoSalary) await salaryApi.cancel(id, 'Hoàn tác nhập trên bảng mức lương');
            await load(true);
            setNotice({ text: 'Đã hoàn tác.' });
          },
        });
      } else if (errors.size) setNotice({ text: `${errors.size} ô chưa lưu được; rê chuột vào ô đỏ để xem lý do.` });
    },
    [allColumns, byId, cells, effective, load],
  );

  const dirtyKeys = [...cells].filter(([, s]) => s.status === 'dirty').map(([k]) => k);
  const onCommit = (row: HrmSalaryTableRow, col: { id: string }) => {
    const key = cellKey(row.employeeId, col.id);
    if (cells.get(key)?.status === 'dirty') void save([key]);
  };
  const onRevert = (row: HrmSalaryTableRow, col: { id: string }) => setCell(cellKey(row.employeeId, col.id), null);

  const onPasteBlock = (row: HrmSalaryTableRow, col: { id: string }, text: string) => {
    const editable = columns.filter((c) => c.edit);
    const startCol = editable.findIndex((c) => c.id === col.id);
    const startRow = visible.findIndex((r) => r.employeeId === row.employeeId);
    if (startCol < 0 || startRow < 0) return;
    setCells((m) => {
      const next = new Map(m);
      text.replace(/\r/g, '').split('\n').filter((l) => l.trim() !== '').forEach((line, i) =>
        line.split('\t').forEach((raw, j) => {
          const r = visible[startRow + i];
          const c = editable[startCol + j];
          if (!r || !c || (c.edit?.kind === 'allowance' && r.ownLocked)) return;
          const n = raw.trim() === '' ? null : parseVnNumber(raw);
          if (raw.trim() !== '' && n === null) return;
          const key = cellKey(r.employeeId, c.id);
          const value = n === null ? '' : String(Math.round(n));
          if (value === currentText(r, c.id)) next.delete(key);
          else next.set(key, { draft: value, status: 'dirty' });
        }),
      );
      return next;
    });
  };

  const bulkTargets = columns
    .filter((c) => c.edit)
    .map((c) => ({ id: c.id, label: c.label, base: c.edit?.kind === 'base' }));
  const applyBulk = (colId: string, op: BulkOp) => {
    setBulkOpen(false);
    const keys: string[] = [];
    const next = new Map(cells);
    let skipped = 0;
    for (const id of selected) {
      const row = byId.get(id);
      const col = allColumns.find((c) => c.id === colId);
      if (!row || !col?.edit) continue;
      let value: string | null;
      if (op.mode === 'CLEAR') value = '';
      else if (op.mode === 'SET') value = String(Math.round(op.amount));
      else {
        const current = row.current?.baseSalary;
        const raised = current ? salaryFromPercent(current, String(op.percent)) : null;
        value = raised === null ? null : String(raised);
      }
      if (value === null || (col.edit.kind === 'allowance' && row.ownLocked)) {
        skipped += 1;
        continue;
      }
      const key = cellKey(id, colId);
      next.set(key, { draft: value, status: 'dirty' });
      keys.push(key);
    }
    setCells(next);
    if (skipped) toast.warning(`Bỏ qua ${skipped} người (chưa có lương hoặc có ngoại lệ riêng).`);
    if (keys.length) void save(keys, undefined, next);
  };

  const openEmployee = useCallback(
    (row: { employeeId: string; fullName: string } | null) => {
      const next = new URLSearchParams(params?.toString() ?? '');
      if (row) {
        next.set('employee', row.employeeId);
        setOpenName(row.fullName);
      } else next.delete('employee');
      router.replace(`${pathname}?${next.toString()}`, { scroll: false });
    },
    [params, pathname, router],
  );

  const exportExcel = () => downloadXlsx(`muc-luong-nhan-vien-${localToday()}.xlsx`, salaryExportRows(visible, columns), 'Muc luong');

  const setFilter = <K extends keyof SalaryFilters>(key: K, value: SalaryFilters[K]) => setFilters((f) => ({ ...f, [key]: value }));
  const unitOptions = [{ value: ALL, label: 'Mọi phòng ban' }, ...(meta?.units ?? []).map((u) => ({ value: u.id, label: u.name }))];
  const positions = [{ value: ALL, label: 'Mọi chức danh' }, ...positionOptions(rows).map((p) => ({ value: p, label: p }))];
  const openRow = rows.find((r) => r.employeeId === openId);
  const sheetName = openRow?.fullName || openName || 'Nhân viên';
  const selectedVisible = visible.filter((r) => selected.has(r.employeeId));

  return (
    <div className="mx-auto flex max-w-[1800px] flex-col gap-3">
      <PageTitle withTabs title="Mức lương nhân viên" />

      <div className="flex flex-wrap items-center gap-2">
        <label className="relative min-w-[180px] flex-1 basis-48">
          <span className="sr-only">Tìm nhân viên</span>
          <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
          <input
            type="search"
            value={filters.search}
            onChange={(e) => setFilter('search', e.target.value)}
            placeholder="Tìm tên hoặc mã nhân viên"
            className="h-9 w-full rounded-md border border-slate-300 bg-white pl-8 pr-3 text-sm outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15"
          />
        </label>
        <div className="w-[calc(50%-4px)] sm:w-40">
          <SearchableSelect height={36} value={filters.unitId} clearable={false} options={unitOptions} placeholder="Phòng ban" onChange={(v) => setFilter('unitId', v || ALL)} />
        </div>
        <div className="w-[calc(50%-4px)] sm:w-40">
          <SearchableSelect height={36} value={filters.position} clearable={false} options={positions} placeholder="Chức danh" onChange={(v) => setFilter('position', v || ALL)} />
        </div>
        <div className="w-[calc(50%-4px)] sm:w-32">
          <SearchableSelect height={36} value={filters.salaryType} clearable={false} options={TYPE_OPTIONS} placeholder="Loại lương" onChange={(v) => setFilter('salaryType', v || ALL)} />
        </div>
        <div className="w-[calc(50%-4px)] sm:w-40">
          <SearchableSelect height={36} value={filters.status} clearable={false} options={STATUS_OPTIONS} placeholder="Trạng thái" onChange={(v) => setFilter('status', v || 'ACTIVE')} />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {canManage ? (
          <label className="flex items-center gap-1.5 text-[13px] font-semibold text-slate-700">
            Áp dụng từ
            <span className="w-36">
              <DatePickerInput height={36} value={effective} onChange={(v: string) => setEffective(v)} aria-label="Ngày áp dụng số nhập" />
            </span>
          </label>
        ) : null}
        {canManage && dirtyKeys.length ? (
          <Button size="sm" className="h-9 bg-blue-600 text-[13px] font-semibold text-white hover:bg-blue-700" onClick={() => void save(dirtyKeys)}>
            Lưu tất cả ({dirtyKeys.length})
          </Button>
        ) : null}
        {canManage && dirtyKeys.length ? (
          <Button size="sm" variant="outline" className="h-9 text-[13px]" onClick={() => setCells(new Map())}>
            Bỏ thay đổi
          </Button>
        ) : null}
        {canManage && selectedVisible.length && bulkTargets.length ? (
          <Button size="sm" variant="outline" className="h-9 text-[13px]" onClick={() => setBulkOpen(true)}>
            Gán cho nhiều người ({selectedVisible.length})
          </Button>
        ) : null}
        <span className="ml-auto flex flex-wrap items-center gap-2">
          <div className="relative" ref={menuRef}>
            <Button size="sm" variant="outline" className="h-9 text-[13px]" aria-label="Cột" title="Ẩn hiện cột" aria-expanded={menuOpen} onClick={() => setMenuOpen((o) => !o)}>
              <Columns3 /> <span className="hidden lg:inline">Cột</span>
            </Button>
            {menuOpen ? (
              <div role="menu" aria-label="Ẩn hiện cột" className="absolute right-0 z-50 mt-1 max-h-80 w-60 overflow-y-auto rounded-md border border-slate-200 bg-white p-2 shadow-lg">
                {allColumns
                  .filter((c) => !c.pinned)
                  .map((c) => (
                    <label key={c.id} className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-[13px] hover:bg-slate-50">
                      <input type="checkbox" checked={!hidden.includes(c.id)} onChange={() => toggleColumn(c.id)} className="size-4 accent-blue-600" />
                      {c.label}
                    </label>
                  ))}
              </div>
            ) : null}
          </div>
          {canManage && canAddItem ? (
            <Button size="sm" variant="outline" className="h-9 text-[13px]" aria-label="Thêm khoản" title="Thêm khoản phụ cấp" onClick={() => setItemOpen(true)}>
              <Plus /> <span className="hidden lg:inline">Thêm khoản</span>
            </Button>
          ) : null}
          {canConfigure && config ? (
            <Button size="sm" variant="outline" className="h-9 text-[13px]" aria-label="Cấu hình cột" title="Cấu hình cột" onClick={() => setColumnsOpen(true)}>
              <SlidersHorizontal /> <span className="hidden lg:inline">Cấu hình cột</span>
            </Button>
          ) : null}
          {canExport ? (
            <Button size="sm" variant="outline" className="h-9 text-[13px]" aria-label="Xuất Excel" title="Xuất Excel" disabled={!visible.length} onClick={exportExcel}>
              <Download /> <span className="hidden lg:inline">Xuất Excel</span>
            </Button>
          ) : null}
        </span>
      </div>

      {error ? (
        <InfoNote tone="red" role="alert">
          {error}
        </InfoNote>
      ) : null}
      {meta?.truncated ? <InfoNote tone="amber" className="!px-2.5 !py-1.5">Chỉ hiện {meta.total} nhân viên đầu; lọc bớt để xem tiếp.</InfoNote> : null}
      {canManage && !loading && !policyMode && hasAllowanceColumn ? (
        <InfoNote tone="amber" className="!px-2.5 !py-1.5">Tính lương theo công thức cũ: phụ cấp cộng vào thu nhập và thực lĩnh, chưa tính thuế, bảo hiểm.</InfoNote>
      ) : null}
      {canManage && !loading && !hasAllowanceColumn ? (
        <InfoNote tone="amber" className="!px-2.5 !py-1.5">Chưa có khoản phụ cấp để nhập{canAddItem ? '. Bấm Thêm khoản để tạo.' : '; nhờ người quản lý chính sách lương thêm.'}</InfoNote>
      ) : null}
      {notice ? (
        <div role="status" className="flex flex-wrap items-center gap-3 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-[13px] text-emerald-900">
          <span>{notice.text}</span>
          {notice.undo ? (
            <button
              type="button"
              className="font-semibold underline"
              onClick={() => {
                const undo = notice.undo;
                setNotice(null);
                void undo?.().catch((e) => toast.error(e instanceof Error ? e.message : 'Không hoàn tác được'));
              }}
            >
              Hoàn tác
            </button>
          ) : null}
          <button type="button" aria-label="Đóng thông báo" className="ml-auto text-emerald-700" onClick={() => setNotice(null)}>
            ×
          </button>
        </div>
      ) : null}

      <SalaryGrid
        columns={columns}
        rows={visible}
        totals={totals}
        sort={sort}
        onSort={setSort}
        selected={selected}
        onToggleRow={(id) =>
          setSelected((s) => {
            const next = new Set(s);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
          })
        }
        onToggleAll={(checked) => setSelected(checked ? new Set(visible.map((r) => r.employeeId)) : new Set())}
        canEdit={canManage}
        canEditAllowance
        cells={cells}
        onDraft={onDraft}
        onCommit={onCommit}
        onRevert={onRevert}
        onPasteBlock={onPasteBlock}
        onOpen={(r) => openEmployee(r)}
        onChangeSalary={(r) => setChangeFor(r)}
        loading={loading && rows.length === 0}
        empty={filters.search || filters.unitId || filters.position || filters.salaryType ? 'Không có nhân viên phù hợp.' : 'Chưa có nhân viên trong phạm vi xem.'}
      />

      {bulkOpen ? <SalaryBulkDialog count={selectedVisible.length} targets={bulkTargets} onApply={applyBulk} onClose={() => setBulkOpen(false)} /> : null}
      {columnsOpen && config ? (
        <SalaryColumnsDialog
          config={config}
          payItems={meta?.allowanceItems ?? []}
          onClose={() => setColumnsOpen(false)}
          onSaved={() => {
            setColumnsOpen(false);
            void load(true);
          }}
        />
      ) : null}
      {itemOpen ? (
        <PayItemDialog
          item={null}
          onClose={() => setItemOpen(false)}
          onSaved={(item) => {
            setItemOpen(false);
            // Mẫu cột đã lưu không tự có khoản mới: thêm cột nhập cho khoản vừa tạo (người có quyền cấu hình cột).
            const saved = config && !config.isDefault && canConfigure && (item.category === 'ALLOWANCE' || item.category === 'EARNING');
            const append = saved
              ? salaryApi.saveColumns([
                  ...config.columns,
                  { key: `PC_${item.id.replace(/-/g, '').slice(0, 8).toUpperCase()}`, title: item.name, group: 'Phụ cấp', scope: 'EMPLOYEE', kind: 'INPUT', source: null, payItemId: item.id, formula: null },
                ])
              : Promise.resolve(null);
            void append.catch(() => toast.error('Đã tạo khoản nhưng chưa thêm được cột; thêm trong Cấu hình cột.')).finally(() => void load(true));
          }}
        />
      ) : null}
      {changeFor ? (
        <SalaryChangeDialog
          employeeId={changeFor.employeeId}
          employeeName={changeFor.fullName}
          defaults={{ baseSalary: changeFor.current?.baseSalary ?? null, salaryType: changeFor.current?.salaryType }}
          onClose={() => setChangeFor(null)}
          onSaved={() => void load(true)}
        />
      ) : null}

      <Sheet open={Boolean(openId)} onOpenChange={(open) => (!open ? openEmployee(null) : undefined)}>
        <SheetContent showCloseButton className="flex h-full w-full flex-col overflow-hidden bg-white p-0 sm:max-w-[760px]">
          <SheetHeader className="px-5 py-4 pr-12">
            <SheetTitle>Hồ sơ lương · {sheetName}</SheetTitle>
            <SheetDescription>{openRow ? [openRow.positionName, openRow.departmentName].filter(Boolean).join(' · ') || ' ' : ' '}</SheetDescription>
          </SheetHeader>
          <div className="min-h-0 flex-1 overflow-y-auto p-4">
            {openId ? <EmployeeSalaryRecord key={openId} employeeId={openId} employeeName={sheetName} manage onChanged={() => void load(true)} /> : null}
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}
