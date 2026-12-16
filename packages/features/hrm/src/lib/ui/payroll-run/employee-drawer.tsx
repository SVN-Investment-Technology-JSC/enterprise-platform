'use client';
import { useMemo, useState } from 'react';
import { CalendarDays, Loader2, Pencil, Plus, Trash2, X } from 'lucide-react';
import type { HrmPayrollItem } from '@enterprise-platform/contracts-hrm';
import { Popconfirm, SearchableSelect, VnNumberInput } from '@enterprise-platform/shared-ui';
import { payrollRunsApi } from '../../hrm-payroll-runs-api';
import { useHrmPermissions } from '../../hrm-permissions';
import { newUuid } from '../../hrm-uuid';
import {
  explainItems,
  isDeductionType,
  PAYROLL_ITEM_TYPE_LABELS,
  snapshotFacts,
  snapshotSegments,
  type ExplainedItem,
} from '../../payroll-run-model';
import { Button } from '../button';
import { EmployeeSalaryRecord } from '../employee-salary-record';
import { Input } from '../input';
import { PayrollTraceDrawer } from '../payroll-trace-drawer';
import { PenaltyEventsDetails } from '../penalty-events-details';
import { readPenaltyEvents } from '../../payslip-view';
import { InfoNote, SectionTabs, kitPanelProps } from '../settings-kit';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '../sheet';
import { toast } from '../toast';
import { useCloseGuard } from '../use-close-guard';
import { dateVn, money } from './run-parts';

type Tab = 'explain' | 'record';

const ADJUST_TYPES = [
  { value: 'EARNING', label: 'Thu nhập bổ sung (thưởng, truy lĩnh...)' },
  { value: 'OTHER_DEDUCTION', label: 'Khấu trừ khác' },
];

/**
 * Ngăn kéo một nhân viên trong bảng lương: "Diễn giải" (từng khoản, cách tính, nguồn chính sách theo đoạn ngày, số liệu công,
 * điều chỉnh tay) và "Hồ sơ lương" (mức lương, bảng lương theo tháng, chính sách đang áp dụng) để kế toán mở hồ sơ một người.
 * Không có `runId` thì chỉ có Hồ sơ lương (mở từ bước Kiểm tra).
 */
export function EmployeePayrollDrawer({
  employee,
  runId,
  items,
  runEditable,
  initialTab = 'explain',
  onChanged,
  onClose,
}: {
  employee: { id: string; name: string };
  runId?: string;
  items: readonly HrmPayrollItem[];
  runEditable: boolean;
  initialTab?: Tab;
  onChanged: () => void;
  onClose: () => void;
}) {
  const { can } = useHrmPermissions();
  const canAdjust = can('hrm.payroll.adjust') && runEditable && Boolean(runId);
  const [tab, setTab] = useState<Tab>(runId ? initialTab : 'record');
  const [trace, setTrace] = useState(false);
  const [form, setForm] = useState({ itemType: 'EARNING', amount: '', reason: '' });
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<{ id: string; amount: string; reason: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const dirty = Boolean((adding && (form.amount || form.reason.trim())) || editing);
  const guard = useCloseGuard({ dirty, busy, onClose });

  const explained = useMemo(() => explainItems(items, employee.id), [items, employee.id]);
  const segments = useMemo(() => snapshotSegments(items, employee.id), [items, employee.id]);
  const facts = useMemo(() => snapshotFacts(items, employee.id), [items, employee.id]);
  const net = explained.find((i) => i.type === 'NET_PAY')?.amount;
  const tabs = [
    ...(runId ? [{ id: 'explain', label: 'Diễn giải' }] : []),
    { id: 'record', label: 'Hồ sơ lương' },
  ];

  async function run(work: () => Promise<unknown>, done: string) {
    setBusy(true);
    setError('');
    try {
      await work();
      toast.success(done);
      onChanged();
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Không thực hiện được');
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function addAdjustment() {
    const amount = Number(form.amount);
    if (!runId || !form.amount || !Number.isFinite(amount) || amount <= 0) return setError('Nhập số tiền lớn hơn 0');
    if (!form.reason.trim()) return setError('Nhập lý do điều chỉnh');
    const ok = await run(
      () =>
        payrollRunsApi.addAdjustment(runId, {
          employeeId: employee.id,
          itemCode: form.itemType === 'EARNING' ? 'MANUAL_EARNING' : 'MANUAL_DEDUCTION',
          itemType: form.itemType as 'EARNING' | 'OTHER_DEDUCTION',
          amount,
          reason: form.reason.trim(),
          operationId: newUuid(),
        }),
      'Đã thêm điều chỉnh; bảng lương về nháp, cần tính lại',
    );
    if (ok) {
      setAdding(false);
      setForm({ itemType: 'EARNING', amount: '', reason: '' });
    }
  }

  async function saveEdit(item: ExplainedItem) {
    if (!editing) return;
    const amount = Number(editing.amount);
    if (!editing.amount || !Number.isFinite(amount) || amount < 0) return setError('Số tiền không hợp lệ');
    if (!editing.reason.trim()) return setError('Nhập lý do điều chỉnh');
    const ok = await run(
      () => payrollRunsApi.updateAdjustment(item.id, { amount, reason: editing.reason.trim(), expectedUpdatedAt: item.item.updatedAt }),
      'Đã sửa điều chỉnh; bảng lương về nháp, cần tính lại',
    );
    if (ok) setEditing(null);
  }

  return (
    <Sheet {...guard.dialogProps} disablePointerDismissal={false}>
      <SheetContent className="flex h-full max-h-screen w-full flex-col overflow-hidden bg-white p-0 sm:max-w-[760px]">
        <SheetHeader className="shrink-0">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <SheetTitle>{employee.name}</SheetTitle>
              <SheetDescription>
                {runId ? `Thực lĩnh ${money(net ?? null)} · bấm Hồ sơ lương để xem mức lương và chính sách` : 'Hồ sơ lương nhân viên'}
              </SheetDescription>
            </div>
            <Button size="icon-sm" variant="ghost" aria-label="Đóng" onClick={guard.requestClose}>
              <X className="size-4" />
            </Button>
          </div>
          <SectionTabs
            tabs={tabs}
            active={tab}
            onChange={(id) => setTab(id as Tab)}
            ariaLabel="Thông tin lương nhân viên"
            idPrefix="payroll-employee"
            className="mt-2"
          />
        </SheetHeader>
        <div className="flex-1 space-y-4 overflow-y-auto p-5 text-[13px]">
          {tab === 'explain' && runId ? (
            <div {...kitPanelProps('payroll-employee', 'explain')} className="space-y-4" data-testid="payroll-explain">
              {error ? (
                <InfoNote tone="red" role="alert">
                  {error}
                </InfoNote>
              ) : null}
              <div className="overflow-x-auto rounded-lg border border-slate-200">
                <table className="w-full border-collapse text-[13px]" aria-label={`Các khoản lương của ${employee.name}`}>
                  <thead className="bg-slate-50 text-left text-[12px] font-bold text-slate-600">
                    <tr>
                      <th className="px-3 py-2">Khoản</th>
                      <th className="px-3 py-2">Cách tính</th>
                      <th className="px-3 py-2 text-right">Số tiền</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {explained.length === 0 ? (
                      <tr>
                        <td colSpan={3} className="px-3 py-6 text-center text-slate-500">
                          Chưa có khoản lương. Tính lương để xem diễn giải.
                        </td>
                      </tr>
                    ) : (
                      explained.map((item) => (
                        <tr key={item.id} className={item.type === 'NET_PAY' ? 'bg-emerald-50/60 font-bold' : ''}>
                          <td className="px-3 py-2 align-top">
                            <span className="block font-semibold text-slate-900">{item.name}</span>
                            <span className="text-[12px] text-slate-500">{PAYROLL_ITEM_TYPE_LABELS[item.type] ?? item.type}</span>
                          </td>
                          <td className="px-3 py-2 align-top break-words whitespace-normal text-slate-700">
                            {editing?.id === item.id ? (
                              <Input
                                aria-label="Lý do điều chỉnh"
                                value={editing.reason}
                                onChange={(e) => setEditing({ ...editing, reason: e.target.value })}
                                className="h-8 text-[13px]"
                              />
                            ) : (
                              <>
                                {item.manual ? <span className="font-medium">{item.item.description}</span> : item.explanation ?? ''}
                                {item.sources.length ? (
                                  <ul className="mt-1 space-y-0.5 text-[12px] text-slate-500">
                                    {item.sources.map((s, i) => (
                                      <li key={i}>Nguồn: {s}</li>
                                    ))}
                                  </ul>
                                ) : null}
                                <PenaltyEventsDetails events={readPenaltyEvents(item.item.calculationSnapshot?.['penaltyEvents'])} label={item.name} />
                              </>
                            )}
                          </td>
                          <td className="px-3 py-2 text-right align-top whitespace-nowrap tabular-nums">
                            {editing?.id === item.id ? (
                              <div className="flex flex-col items-end gap-1">
                                <VnNumberInput
                                  aria-label="Số tiền điều chỉnh"
                                  value={editing.amount}
                                  maxDecimals={0}
                                  onChange={(v) => setEditing({ ...editing, amount: v })}
                                  className="h-8 w-32 rounded-md border border-slate-300 px-2 text-right text-[13px]"
                                />
                                <div className="flex gap-1">
                                  <Button size="xs" variant="outline" onClick={() => setEditing(null)} disabled={busy}>
                                    Huỷ
                                  </Button>
                                  <Button size="xs" className="bg-blue-600 text-white hover:bg-blue-700" onClick={() => void saveEdit(item)} disabled={busy}>
                                    Lưu
                                  </Button>
                                </div>
                              </div>
                            ) : (
                              <>
                                <span className={isDeductionType(item.type) ? 'text-rose-700' : ''}>
                                  {isDeductionType(item.type) ? '−' : ''}
                                  {money(item.amount)}
                                </span>
                                {item.manual && canAdjust ? (
                                  <span className="mt-1 flex justify-end gap-1">
                                    <Button
                                      size="icon-xs"
                                      variant="ghost"
                                      aria-label={`Sửa điều chỉnh ${item.item.description}`}
                                      onClick={() => setEditing({ id: item.id, amount: String(item.amount), reason: item.item.description })}
                                    >
                                      <Pencil className="size-3" />
                                    </Button>
                                    <Popconfirm
                                      title="Xoá điều chỉnh này?"
                                      description="Bảng lương về nháp và cần tính lại."
                                      reasonRequired
                                      reasonLabel="Lý do xoá"
                                      okText="Xoá"
                                      onConfirm={async (reason) => {
                                        await run(
                                          () =>
                                            payrollRunsApi.deleteAdjustment(item.id, {
                                              reason: reason ?? '',
                                              expectedUpdatedAt: item.item.updatedAt,
                                            }),
                                          'Đã xoá điều chỉnh; bảng lương về nháp, cần tính lại',
                                        );
                                      }}
                                    >
                                      <Button size="icon-xs" variant="ghost" aria-label={`Xoá điều chỉnh ${item.item.description}`}>
                                        <Trash2 className="size-3 text-rose-600" />
                                      </Button>
                                    </Popconfirm>
                                  </span>
                                ) : null}
                              </>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>

              {canAdjust ? (
                adding ? (
                  <div className="space-y-2 rounded-lg border border-blue-100 bg-blue-50/40 p-3" data-testid="payroll-adjust-form">
                    <p className="text-[13px] font-semibold text-slate-800">Thêm điều chỉnh tay</p>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1.4fr_1fr]">
                      <SearchableSelect
                        height={36}
                        value={form.itemType}
                        clearable={false}
                        options={ADJUST_TYPES}
                        onChange={(v) => setForm({ ...form, itemType: v || 'EARNING' })}
                      />
                      <VnNumberInput
                        aria-label="Số tiền"
                        placeholder="Số tiền"
                        value={form.amount}
                        maxDecimals={0}
                        onChange={(v) => setForm({ ...form, amount: v })}
                        className="h-9 rounded-md border border-slate-300 bg-white px-2 text-right text-[13px]"
                      />
                    </div>
                    <Input
                      aria-label="Lý do điều chỉnh"
                      placeholder="Lý do (hiện trên phiếu lương), ví dụ: Thưởng dự án tháng 12"
                      value={form.reason}
                      onChange={(e) => setForm({ ...form, reason: e.target.value })}
                      className="h-9 bg-white text-[13px]"
                    />
                    <div className="flex justify-end gap-2">
                      <Button size="sm" variant="outline" onClick={() => setAdding(false)} disabled={busy}>
                        Huỷ
                      </Button>
                      <Button size="sm" className="bg-blue-600 text-white hover:bg-blue-700" onClick={() => void addAdjustment()} disabled={busy}>
                        {busy ? <Loader2 className="size-3.5 animate-spin" /> : 'Thêm điều chỉnh'}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
                    <Plus className="size-3.5" />
                    Thêm điều chỉnh tay
                  </Button>
                )
              ) : null}

              {segments.length > 1 ? (
                <div className="space-y-1">
                  <p className="text-[13px] font-bold text-slate-800">Đoạn ngày trong kỳ</p>
                  <ul className="space-y-0.5 text-slate-700">
                    {segments.map((s) => (
                      <li key={s.from}>
                        {dateVn(s.from)} – {dateVn(s.to)}
                        {s.position || s.unit ? `: ${[s.position, s.unit].filter(Boolean).join(', ')}` : ''}
                      </li>
                    ))}
                  </ul>
                  <p className="text-[12px] text-slate-500">Mỗi đoạn tính theo mức lương và chính sách hiệu lực của đoạn.</p>
                </div>
              ) : null}

              {facts.length ? (
                <div className="space-y-1">
                  <p className="text-[13px] font-bold text-slate-800">Số liệu công đã dùng (bảng công đã khoá)</p>
                  <dl className="grid grid-cols-2 gap-x-4 gap-y-1 rounded-lg border border-slate-200 bg-slate-50 p-3 sm:grid-cols-3">
                    {facts.map((f) => (
                      <div key={f.label}>
                        <dt className="text-[12px] text-slate-500">{f.label}</dt>
                        <dd className="font-semibold text-slate-900 tabular-nums">{f.value}</dd>
                      </div>
                    ))}
                  </dl>
                </div>
              ) : null}

              {can('hrm.payroll.read') ? (
                <Button size="sm" variant="outline" onClick={() => setTrace(true)}>
                  <CalendarDays className="size-3.5" />
                  Xem công từng ngày và đơn từ
                </Button>
              ) : null}
            </div>
          ) : (
            <div {...kitPanelProps('payroll-employee', 'record')}>
              <EmployeeSalaryRecord employeeId={employee.id} employeeName={employee.name} manage={can('hrm.salary.manage')} />
            </div>
          )}
        </div>
      </SheetContent>
      {guard.confirm}
      {trace && runId ? <PayrollTraceDrawer runId={runId} employeeId={employee.id} onClose={() => setTrace(false)} /> : null}
    </Sheet>
  );
}
