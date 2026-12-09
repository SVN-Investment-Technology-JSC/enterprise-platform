'use client';
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import * as XLSX from 'xlsx-js-style';
import { FileDown, FileUp, Loader2, Lock, RotateCcw, Save, Search } from 'lucide-react';
import type { HrmPayrollVariableInputRow, HrmPayrollVariableInputSheet } from '@enterprise-platform/contracts-hrm';
import { useBeforeUnloadGuard, VnNumberInput } from '@enterprise-platform/shared-ui';
import { payrollRunsApi } from '../../hrm-payroll-runs-api';
import { useHrmPermissions } from '../../hrm-permissions';
import { downloadXlsx } from '../../hrm-xlsx';
import {
  canonicalValue,
  cellKey,
  inputColumnTitle,
  parseVariableInputImport,
  payrollMonthText,
  variableInputChanges,
  variableInputExportRows,
} from '../../payroll-run-model';
import { Button } from '../button';
import { Input } from '../input';
import { SortableTable, type SortableColumn } from '../my-leave/sortable-table';
import { InfoNote } from '../settings-kit';
import { toast } from '../toast';
import { StepPanel } from './run-parts';

const fold = (v: string) =>
  v
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd')
    .toLowerCase();

/** Số đang hiển thị của ô: số đang gõ nếu có, không thì số đã lưu. */
const shownValue = (edits: Readonly<Record<string, string>>, employeeId: string, payItemId: string, stored: number | null) => {
  const key = cellKey(employeeId, payItemId);
  return key in edits ? edits[key] : canonicalValue(stored);
};

/**
 * Bước 2: bảng nhập phát sinh của tháng (hàng = nhân viên, cột = khoản KPI / nhập số thực tế theo chính sách).
 * Lưu theo lô; nhập/xuất Excel; khoá khi tháng đã chốt lương và không có lần điều chỉnh đang mở.
 */
export function InputsStep({
  month,
  onSaved,
  onDirtyChange,
}: {
  month: string;
  onSaved: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const { can } = useHrmPermissions();
  const canInput = can('hrm.payroll.input');
  const [sheet, setSheet] = useState<HrmPayrollVariableInputSheet | null>(null);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [importErrors, setImportErrors] = useState<string[]>([]);
  const [search, setSearch] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(() => {
    setLoading(true);
    setError('');
    return payrollRunsApi
      .inputSheet(month)
      .then((data) => {
        setSheet(data);
        setEdits({});
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Không tải được bảng nhập phát sinh'))
      .finally(() => setLoading(false));
  }, [month]);

  useEffect(() => {
    void load();
  }, [load]);

  const changes = useMemo(() => (sheet ? variableInputChanges(sheet, edits) : []), [sheet, edits]);
  const dirty = changes.length > 0;
  useBeforeUnloadGuard(dirty && !saving);
  useEffect(() => onDirtyChange?.(dirty), [dirty, onDirtyChange]);

  const editable = Boolean(sheet && !sheet.locked && canInput);

  const rows = useMemo(() => {
    const q = fold(search.trim());
    return (sheet?.rows ?? []).filter((r) => !q || fold(`${r.employeeName} ${r.departmentName ?? ''}`).includes(q));
  }, [sheet, search]);

  const columns = useMemo<SortableColumn<HrmPayrollVariableInputRow>[]>(() => {
    if (!sheet) return [];
    return [
      {
        key: 'name',
        label: 'Nhân viên',
        width: 200,
        sortValue: (r) => r.employeeName,
        render: (r) => <span className="font-semibold text-slate-900">{r.employeeName}</span>,
      },
      {
        key: 'unit',
        label: 'Đơn vị',
        width: 160,
        sortValue: (r) => r.departmentName ?? '',
        render: (r) => <span className="text-slate-600">{r.departmentName ?? ''}</span>,
      },
      ...sheet.items.map<SortableColumn<HrmPayrollVariableInputRow>>((item) => ({
        key: item.payItemId,
        label: `${inputColumnTitle(item)}${item.required ? ' *' : ''}`,
        width: item.kind === 'KPI' ? 130 : 170,
        align: 'right',
        sortValue: (r) => {
          const cell = r.cells.find((c) => c.payItemId === item.payItemId);
          const text = shownValue(edits, r.employeeId, item.payItemId, cell?.value ?? null);
          return text === '' ? null : Number(text);
        },
        render: (r) => {
          const cell = r.cells.find((c) => c.payItemId === item.payItemId);
          if (!cell) return <span className="text-slate-300">—</span>;
          const text = shownValue(edits, r.employeeId, item.payItemId, cell.value);
          const missing = cell.applicable && cell.required && text === '';
          if (!editable)
            return (
              <span className={missing ? 'font-semibold text-red-600' : 'tabular-nums'}>
                {text === '' ? (missing ? 'Chưa nhập' : '—') : Number(text).toLocaleString('vi-VN')}
                {text !== '' && cell.kind === 'KPI' ? '%' : ''}
              </span>
            );
          return (
            <div className="space-y-0.5">
              <div className="flex items-center justify-end gap-1">
                <VnNumberInput
                  aria-label={`${item.payItemName} của ${r.employeeName}`}
                  value={text}
                  maxDecimals={cell.kind === 'KPI' ? 2 : 0}
                  onChange={(canonical) => setEdits((prev) => ({ ...prev, [cellKey(r.employeeId, item.payItemId)]: canonical }))}
                  placeholder={cell.kind === 'KPI' ? '%' : 'Số tiền'}
                  className={`h-8 w-full min-w-0 rounded-md border px-2 text-right text-[13px] tabular-nums outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100 ${
                    missing ? 'border-red-300 bg-red-50/50' : 'border-slate-300 bg-white'
                  }`}
                />
                {cell.kind === 'KPI' ? <span className="text-[12px] text-slate-500">%</span> : null}
              </div>
              {!cell.applicable ? <p className="text-[11px] text-amber-700">Khoản không còn áp dụng; có thể xoá trắng</p> : null}
            </div>
          );
        },
      })),
    ];
  }, [sheet, edits, editable]);

  async function save() {
    if (!changes.length) return;
    setSaving(true);
    setError('');
    try {
      const result = await payrollRunsApi.saveInputs({ month, rows: changes });
      toast.success(
        `Đã lưu ${result.saved + result.deleted} ô số nhập${
          result.invalidatedRuns ? `; ${result.invalidatedRuns} lần tính chuyển về nháp, cần tính lại lương` : ''
        }`,
      );
      await load();
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Không lưu được số nhập');
    } finally {
      setSaving(false);
    }
  }

  function exportExcel() {
    if (!sheet) return;
    downloadXlsx(`Nhap_phat_sinh_${month}.xlsx`, variableInputExportRows(sheet, edits), 'Nhap phat sinh');
  }

  async function importExcel(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !sheet) return;
    try {
      const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
      const ws = wb.SheetNames[0] ? wb.Sheets[wb.SheetNames[0]] : undefined;
      if (!ws) throw new Error('empty');
      const parsed = parseVariableInputImport(sheet, XLSX.utils.sheet_to_json<Record<string, unknown>>(ws, { defval: '' }));
      setEdits((prev) => ({ ...prev, ...parsed.edits }));
      setImportErrors(parsed.errors);
      toast.info(`Đã đọc ${parsed.matched} ô từ tệp. Kiểm tra lại rồi bấm Lưu.`);
    } catch {
      setImportErrors(['Không đọc được tệp Excel. Dùng tệp .xlsx xuất từ chính bảng này.']);
    }
  }

  return (
    <StepPanel
      title={`Nhập phát sinh ${payrollMonthText(month).toLowerCase()}`}
      testId="payroll-step-inputs"
      description="Các khoản theo KPI và số tiền thực tế của chính sách lương. Số nhập gắn theo tháng; lưu xong các lần tính chưa chốt của tháng về nháp để tính lại."
      actions={
        <>
          <Button size="sm" variant="outline" className="h-8 text-[13px]" onClick={exportExcel} disabled={!sheet?.rows.length}>
            <FileDown className="size-3.5" />
            Xuất Excel
          </Button>
          {editable ? (
            <>
              <Button size="sm" variant="outline" className="h-8 text-[13px]" onClick={() => fileRef.current?.click()}>
                <FileUp className="size-3.5" />
                Nhập từ Excel
              </Button>
              <input
                ref={fileRef}
                type="file"
                accept=".xlsx,.xls"
                className="hidden"
                aria-label="Chọn tệp Excel số nhập"
                onChange={(e) => void importExcel(e)}
              />
              <Button size="sm" variant="outline" className="h-8 text-[13px]" disabled={!dirty || saving} onClick={() => setEdits({})}>
                <RotateCcw className="size-3.5" />
                Bỏ thay đổi
              </Button>
              <Button
                size="sm"
                className="h-8 bg-blue-600 text-[13px] font-semibold text-white hover:bg-blue-700"
                disabled={!dirty || saving}
                onClick={() => void save()}
              >
                {saving ? <Loader2 className="size-3.5 animate-spin" /> : <Save className="size-3.5" />}
                {dirty ? `Lưu (${changes.length})` : 'Lưu'}
              </Button>
            </>
          ) : null}
        </>
      }
    >
      {sheet?.locked ? (
        <InfoNote tone="amber" icon={Lock}>
          {sheet.lockReason}
        </InfoNote>
      ) : sheet && !canInput ? (
        <InfoNote>Bạn chỉ xem được số nhập; cần quyền nhập số liệu lương để sửa.</InfoNote>
      ) : null}
      {error ? (
        <InfoNote tone="red" role="alert">
          {error}
        </InfoNote>
      ) : null}
      {importErrors.length ? (
        <InfoNote tone="amber" role="alert">
          <p className="font-semibold">Một số ô trong tệp không nhận được:</p>
          <ul className="mt-1 list-disc pl-4">
            {importErrors.slice(0, 20).map((m, i) => (
              <li key={i}>{m}</li>
            ))}
          </ul>
          {importErrors.length > 20 ? <p>và {importErrors.length - 20} ô khác.</p> : null}
        </InfoNote>
      ) : null}
      {sheet && !sheet.items.length && !loading ? (
        <InfoNote>
          Tháng này không có khoản nào cần nhập (chính sách lương không có khoản theo KPI hay nhập số tiền thực tế). Chuyển sang bước
          Tính lương.
        </InfoNote>
      ) : (
        <>
          <div className="relative max-w-sm">
            <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-slate-400" />
            <Input
              aria-label="Tìm nhân viên trong bảng nhập"
              placeholder="Tìm nhân viên hoặc đơn vị..."
              className="h-9 pl-9 text-[13px]"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <SortableTable
            label={`Bảng nhập phát sinh ${payrollMonthText(month)}`}
            testId="payroll-inputs-grid"
            columns={columns}
            rows={rows}
            rowKey={(r) => r.employeeId}
            loading={loading && !sheet}
            empty="Không có nhân viên nào cần nhập số trong tháng này."
          />
          {sheet?.items.some((i) => i.required) ? (
            <p className="text-[12px] text-slate-500">Dấu * là khoản bắt buộc nhập; thiếu thì không tính được lương của người đó.</p>
          ) : null}
        </>
      )}
    </StepPanel>
  );
}
