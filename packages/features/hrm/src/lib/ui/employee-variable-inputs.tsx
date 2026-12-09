'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { ChevronLeft, ChevronRight, Loader2, Lock, Save } from 'lucide-react';
import type {
  HrmEmployeeVariableInputCell,
  HrmEmployeeVariableInputMonth,
  HrmEmployeeVariableInputYear,
} from '@enterprise-platform/contracts-hrm';
import { VnNumberInput } from '@enterprise-platform/shared-ui';
import { HrmApiError } from '../hrm-api';
import { useHrmPermissions } from '../hrm-permissions';
import { salaryApi } from '../hrm-salary-api';
import { formatMoneyVnd } from '../hrm-salary-format';
import { Button } from './button';
import { Input } from './input';
import { SortableTable, type SortableColumn } from './my-leave/sortable-table';
import { InfoNote, StatusPill } from './settings-kit';
import { toast } from './toast';

type Item = HrmEmployeeVariableInputYear['items'][number];
type Kind = Item['kind'];

const monthLabel = (month: string) => `${month.slice(5, 7)}/${month.slice(0, 4)}`;
const cellKey = (month: string, payItemId: string) => `${month}|${payItemId}`;
const storedText = (cell: HrmEmployeeVariableInputCell | undefined) => (cell?.value == null ? '' : String(cell.value));
const cellOf = (month: HrmEmployeeVariableInputMonth, payItemId: string) => month.cells.find((c) => c.payItemId === payItemId);

const moneyClass =
  'h-9 w-full rounded-md border border-slate-300 px-2.5 text-right font-mono text-[14px] outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15';

/** Kiểm tra số đã gõ; trả về thông báo lỗi tiếng Việt hoặc null. */
export function variableInputError(kind: Kind, text: string): string | null {
  if (text.trim() === '') return null;
  const n = Number(text);
  if (!Number.isFinite(n) || n < 0) return kind === 'KPI' ? '%KPI phải là số không âm' : 'Số tiền phải là số không âm';
  if (kind === 'KPI' && n > 1000) return '%KPI tối đa 1000';
  return null;
}

/** Số hiển thị (chỉ xem) của một ô: % cho KPI, tiền cho số thực tế. */
function ReadOnlyValue({ cell }: { cell: HrmEmployeeVariableInputCell }) {
  if (cell.value == null)
    return cell.required ? <span className="text-amber-700">Chưa nhập</span> : <span className="text-slate-400">----</span>;
  return (
    <span className="font-mono">
      {cell.kind === 'KPI' ? `${cell.value.toLocaleString('vi-VN')} %` : formatMoneyVnd(cell.value)}
    </span>
  );
}

function buildColumns(
  items: readonly Item[],
  drafts: Readonly<Record<string, string>>,
  canInput: boolean,
  setDraft: (key: string, value: string) => void,
): SortableColumn<HrmEmployeeVariableInputMonth>[] {
  return [
    {
      key: 'month',
      label: 'Tháng',
      width: 110,
      sortValue: (m) => m.month,
      render: (m) => (
        <span className="flex flex-col items-start gap-0.5">
          <span className="font-semibold text-slate-900">{monthLabel(m.month)}</span>
          {m.locked ? (
            <span title={m.lockReason ?? undefined}>
              <StatusPill tone="green">
                <Lock aria-hidden="true" className="mr-0.5 inline size-3" />
                Đã chốt
              </StatusPill>
            </span>
          ) : null}
        </span>
      ),
    },
    ...items.map(
      (item): SortableColumn<HrmEmployeeVariableInputMonth> => ({
        key: item.payItemId,
        label: item.kind === 'KPI' ? `${item.payItemName} (%KPI)` : item.payItemName,
        width: 170,
        align: 'right',
        sortValue: (m) => {
          const key = cellKey(m.month, item.payItemId);
          const text = key in drafts ? drafts[key] : storedText(cellOf(m, item.payItemId));
          return text === '' ? null : Number(text);
        },
        render: (m) => {
          const cell = cellOf(m, item.payItemId);
          if (!cell)
            return (
              <span className="text-slate-300" title="Khoản này không áp dụng trong tháng">
                --
              </span>
            );
          const label = `${item.payItemName} tháng ${monthLabel(m.month)}`;
          const hint = !cell.applicable ? (
            <span className="block text-[11px] text-slate-500">Khoản không còn áp dụng</span>
          ) : cell.note ? (
            <span className="block text-[11px] text-slate-500">{cell.note}</span>
          ) : null;
          if (!canInput || m.locked)
            return (
              <span className="flex flex-col items-end">
                <ReadOnlyValue cell={cell} />
                {hint}
              </span>
            );
          const key = cellKey(m.month, item.payItemId);
          const text = key in drafts ? drafts[key] : storedText(cell);
          const problem = variableInputError(cell.kind, text);
          return (
            <span className="flex flex-col items-end gap-0.5">
              {cell.kind === 'KPI' ? (
                <span className="flex w-full items-center gap-1">
                  <Input
                    type="number"
                    inputMode="decimal"
                    min={0}
                    step="0.01"
                    aria-label={label}
                    aria-invalid={problem ? true : undefined}
                    value={text}
                    placeholder={cell.required ? 'Bắt buộc' : ''}
                    onChange={(e) => setDraft(key, e.target.value)}
                    className="text-right font-mono"
                  />
                  <span className="text-[13px] text-slate-500">%</span>
                </span>
              ) : (
                <VnNumberInput
                  aria-label={label}
                  aria-invalid={problem ? true : undefined}
                  value={text}
                  onChange={(next) => setDraft(key, next)}
                  maxDecimals={0}
                  placeholder={cell.required ? 'Bắt buộc' : 'Ví dụ 500.000'}
                  className={moneyClass}
                />
              )}
              {problem ? <span className="text-[11px] text-red-700">{problem}</span> : hint}
            </span>
          );
        },
      }),
    ),
  ];
}

/**
 * Thưởng và phát sinh theo tháng trong hồ sơ lương nhân viên: bảng tháng × khoản (%KPI, số tiền thực tế) theo chính sách đang
 * áp dụng từng tháng. Người có `hrm.payroll.input` sửa từng ô và lưu (theo tháng, qua `PUT payroll-variable-inputs`); tháng đã
 * chốt lương bị khoá. Không có quyền xem (403) thì gọi `onForbidden` và không hiện gì.
 */
export function EmployeeVariableInputsPanel({
  employeeId,
  employeeName,
  onForbidden,
  initialYear,
}: {
  employeeId: string;
  employeeName: string;
  onForbidden?: () => void;
  initialYear?: string;
}) {
  const { can } = useHrmPermissions();
  const canInput = can('hrm.payroll.input');
  const [year, setYear] = useState(() => initialYear ?? String(new Date().getFullYear()));
  const [data, setData] = useState<HrmEmployeeVariableInputYear | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [forbidden, setForbidden] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const forbiddenRef = useRef(onForbidden);
  forbiddenRef.current = onForbidden;

  /** `keepError`: tải lại sau khi lưu lỗi, giữ thông báo lỗi để người dùng đọc. */
  const load = useCallback(async (keepError = false) => {
    setLoading(true);
    try {
      const result = await salaryApi.variableInputYear(employeeId, year);
      setData(result.data);
      setDrafts({});
      if (!keepError) setError('');
    } catch (e) {
      if (e instanceof HrmApiError && e.status === 403) {
        setForbidden(true);
        forbiddenRef.current?.();
        return;
      }
      setData(null);
      setError(e instanceof Error ? e.message : 'Không tải được thưởng và phát sinh');
    } finally {
      setLoading(false);
    }
  }, [employeeId, year]);

  useEffect(() => {
    void load();
  }, [load]);

  const items = useMemo(() => data?.items ?? [], [data]);
  const months = useMemo(() => [...(data?.months ?? [])], [data]);

  /** Ô đã sửa khác số đã lưu. */
  const changes = useMemo(() => {
    const result: { month: string; cell: HrmEmployeeVariableInputCell; text: string }[] = [];
    for (const month of months) {
      if (month.locked) continue;
      for (const cell of month.cells) {
        const key = cellKey(month.month, cell.payItemId);
        if (!(key in drafts)) continue;
        const text = drafts[key];
        if (text === storedText(cell)) continue;
        if (text.trim() !== '' && cell.value != null && Number(text) === cell.value) continue;
        result.push({ month: month.month, cell, text });
      }
    }
    return result;
  }, [drafts, months]);
  const invalid = changes.some((c) => variableInputError(c.cell.kind, c.text));

  const setDraft = useCallback((key: string, value: string) => setDrafts((d) => ({ ...d, [key]: value })), []);
  const columns = useMemo(() => buildColumns(items, drafts, canInput, setDraft), [items, drafts, canInput, setDraft]);

  async function save() {
    if (!changes.length || invalid) return;
    setSaving(true);
    setError('');
    const byMonth = new Map<string, typeof changes>();
    for (const change of changes) byMonth.set(change.month, [...(byMonth.get(change.month) ?? []), change]);
    let invalidated = 0;
    let failed = false;
    try {
      for (const [month, list] of byMonth) {
        const result = await salaryApi.saveVariableInputs({
          month,
          rows: list.map((c) => ({
            employeeId,
            payItemId: c.cell.payItemId,
            value: c.text.trim() === '' ? null : Number(c.text),
            note: c.cell.note,
          })),
        });
        invalidated += result.data.invalidatedRuns;
      }
      toast.success(
        invalidated
          ? `Đã lưu. ${invalidated} bảng lương chưa chốt của tháng đã sửa cần tính lại.`
          : 'Đã lưu thưởng và phát sinh',
      );
    } catch (e) {
      failed = true;
      setError(e instanceof Error ? e.message : 'Không lưu được thưởng và phát sinh');
    } finally {
      setSaving(false);
      void load(failed);
    }
  }

  if (forbidden) return null;

  const anyLocked = months.some((m) => m.locked);
  const yearNo = Number(year);
  const editable = canInput && months.some((m) => !m.locked && m.cells.length > 0);

  return (
    <div className="space-y-2" data-testid="employee-variable-inputs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1" role="group" aria-label="Chọn năm">
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label="Năm trước"
            disabled={saving}
            onClick={() => setYear(String(yearNo - 1))}
            className="h-8 px-2"
          >
            <ChevronLeft className="size-4" />
          </Button>
          <span className="min-w-20 text-center text-[13px] font-semibold text-slate-800" aria-live="polite">
            Năm {year}
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label="Năm sau"
            disabled={saving}
            onClick={() => setYear(String(yearNo + 1))}
            className="h-8 px-2"
          >
            <ChevronRight className="size-4" />
          </Button>
        </div>
        {editable ? (
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!Object.keys(drafts).length || saving}
              onClick={() => setDrafts({})}
              className="h-8 px-3 text-xs font-semibold"
            >
              Hoàn tác
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={!changes.length || invalid || saving}
              onClick={() => void save()}
              className="h-8 gap-1.5 px-3 text-xs font-semibold"
            >
              {saving ? <Loader2 className="size-3.5 animate-spin" /> : <Save className="size-3.5" />}
              {saving ? 'Đang lưu...' : changes.length ? `Lưu thay đổi (${changes.length})` : 'Lưu thay đổi'}
            </Button>
          </div>
        ) : null}
      </div>

      {error ? (
        <InfoNote tone="red" role="alert">
          {error}
        </InfoNote>
      ) : null}

      {!loading && data && !items.length ? (
        <InfoNote>
          Năm {year} nhân viên này chưa có khoản nào tính theo KPI hoặc nhập số tiền thực tế (thưởng, phát sinh). Muốn nhập, thêm
          khoản với cách tính &quot;Theo KPI&quot; hoặc &quot;Nhập số tiền thực tế&quot; vào chính sách đang áp dụng ở tab{' '}
          <Link href="/payroll?view=policies" className="font-semibold text-blue-700 underline">
            Chính sách lương
          </Link>
          .
        </InfoNote>
      ) : (
        <SortableTable
          label={`Thưởng và phát sinh năm ${year} của ${employeeName}`}
          columns={columns}
          rows={months}
          rowKey={(m) => m.month}
          loading={loading}
          empty="Chưa có tháng nào cần nhập."
        />
      )}

      {anyLocked ? (
        <p className="text-[12px] text-slate-500">
          Tháng đã chốt lương bị khoá: số đã dùng để tính lương được giữ nguyên. Muốn sửa, mở lần điều chỉnh sau chốt ở tab Bảng
          lương.
        </p>
      ) : null}
      {editable ? (
        <p className="text-[12px] text-slate-500">
          Số nhập dùng khi tính lương tháng đó. Sửa số của tháng đã tính nhưng chưa chốt thì bảng lương tháng đó phải tính lại.
        </p>
      ) : null}
    </div>
  );
}
