'use client';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  ArrowLeft,
  Banknote,
  Calculator,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Loader2,
  Lock,
  Plus,
  RotateCcw,
  Send,
  Undo2,
  XCircle,
} from 'lucide-react';
import type { HrmPayrollItem, HrmPayrollPeriodOverview, HrmPayrollRunSummary } from '@enterprise-platform/contracts-hrm';
import { Popconfirm, SearchableSelect } from '@enterprise-platform/shared-ui';
import { downloadHrmExport } from '../../hrm-api';
import { payrollRunsApi, type PayrollRunTotal } from '../../hrm-payroll-runs-api';
import { useHrmPermissions } from '../../hrm-permissions';
import { downloadXlsx } from '../../hrm-xlsx';
import {
  activeRun,
  apiErrorDetail,
  currentRunStep,
  latestFinalized,
  openAdjustmentRun,
  payableRows,
  payrollMonthText,
  payrollResultRows,
  runStatusLabel,
  runStatusTone,
  runStepState,
  type PayrollResultRow,
  type PayrollRunStepId,
} from '../../payroll-run-model';
import { Button } from '../button';
import { InfoNote, StatusPill } from '../settings-kit';
import { toast } from '../toast';
import { EmployeePayrollDrawer } from './employee-drawer';
import { FinalizeConfirmDialog } from './finalize-confirm-dialog';
import { InputsStep } from './inputs-step';
import { PrecheckStep } from './precheck-step';
import { PayrollResultsTable } from './results-table';
import { dateTimeVn, dateVn, ErrorBox, money, RunStepper, StepPanel } from './run-parts';

const EDITABLE = ['DRAFT', 'CALCULATED', 'REJECTED'];

function runOptionLabel(run: HrmPayrollRunSummary) {
  const kind = run.runKind === 'ADJUSTMENT' ? `Điều chỉnh lần ${run.runNo}` : `Bảng lương lần ${run.runNo}`;
  return `${kind} · ${runStatusLabel(run.status)}`;
}

const actorText = (actor: HrmPayrollRunSummary['calculatedBy']) => (actor ? (actor.name ?? 'Người dùng khác') : '');
const trail = (actor: HrmPayrollRunSummary['calculatedBy'], at: string | null, empty: string) =>
  at ? `${actorText(actor) || '—'} · ${dateTimeVn(at)}` : empty;

/**
 * Chi tiết một kỳ lương: thanh bước Kiểm tra → Nhập phát sinh → Tính lương → Duyệt → Chốt và phát hành. Mỗi bước chỉ hiện nút
 * người dùng có quyền; máy chủ vẫn kiểm quyền và trạng thái. Người chỉ xem theo đơn vị thấy kết quả đã chốt, không có nút ghi.
 */
export function PayrollPeriodDetail({
  period,
  scope,
  onBack,
  onChanged,
}: {
  period: HrmPayrollPeriodOverview;
  scope: 'company' | 'unit';
  onBack: () => void;
  onChanged: () => Promise<void>;
}) {
  const { can } = useHrmPermissions();
  const full = scope === 'company' && can('hrm.payroll.read');
  const runs = useMemo(() => period.runs.filter((r) => r.status !== 'CANCELLED'), [period.runs]);
  const [runId, setRunId] = useState(() => activeRun(runs)?.id ?? '');
  const run = runs.find((r) => r.id === runId) ?? activeRun(runs);
  const adjustment = run?.runKind === 'ADJUSTMENT';
  const [requireReview, setRequireReview] = useState(true);
  const [step, setStep] = useState<PayrollRunStepId>(() => currentRunStep(run?.status, true));
  const [stepKey, setStepKey] = useState(`${run?.id ?? ''}|true`);
  const [totals, setTotals] = useState<PayrollRunTotal[]>([]);
  const [items, setItems] = useState<HrmPayrollItem[]>([]);
  const [baseNet, setBaseNet] = useState<Map<string, number> | null>(null);
  const [loadingRun, setLoadingRun] = useState(false);
  const [busy, setBusy] = useState('');
  const [confirmFinalize, setConfirmFinalize] = useState(false);
  const [error, setError] = useState<{ message: string; details: string[] } | null>(null);
  const [drawer, setDrawer] = useState<{ id: string; name: string; tab: 'explain' | 'record'; withRun: boolean } | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());

  // Đổi lần tính (hoặc biết cấu hình duyệt): mở đúng bước đang làm. Thao tác trong lần tính tự chọn bước kế tiếp.
  const nextKey = `${run?.id ?? ''}|${requireReview}`;
  if (nextKey !== stepKey) {
    setStepKey(nextKey);
    setStep(currentRunStep(run?.status, requireReview));
    setSelected(new Set());
  }

  useEffect(() => {
    if (!full) return;
    let alive = true;
    payrollRunsApi
      .sodSettings()
      .then((s) => alive && setRequireReview(s.requireReview))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [full]);

  const currentId = run?.id ?? '';
  const baseRunId = run?.runKind === 'ADJUSTMENT' ? run.adjustsRunId : null;
  const loadRun = useCallback(async () => {
    if (!currentId) {
      setTotals([]);
      setItems([]);
      setBaseNet(null);
      return;
    }
    setLoadingRun(true);
    try {
      const [t, i] = await Promise.all([payrollRunsApi.totals(currentId), payrollRunsApi.items(currentId)]);
      setTotals(t);
      setItems(i);
      if (baseRunId) {
        const base = await payrollRunsApi.totals(baseRunId).catch(() => [] as PayrollRunTotal[]);
        setBaseNet(new Map(base.map((b) => [b.employee_id, Number(b.net_salary)])));
      } else setBaseNet(null);
    } catch (e) {
      setError(apiErrorDetail(e, 'Không tải được kết quả lương'));
    } finally {
      setLoadingRun(false);
    }
  }, [currentId, baseRunId]);

  // Tải lại khi đổi lần tính hoặc lần tính vừa đổi (updatedAt mới sau mỗi thao tác).
  const runVersion = run?.updatedAt ?? '';
  useEffect(() => {
    void loadRun();
  }, [loadRun, runVersion]);

  const rows = useMemo(
    () => payrollResultRows(totals, items, adjustment ? (baseNet ?? new Map()) : null),
    [totals, items, baseNet, adjustment],
  );
  const showResults = Boolean(run && run.status !== 'DRAFT' && totals.length > 0);
  const editable = Boolean(run && EDITABLE.includes(run.status));
  const finalizedLatest = latestFinalized(runs);
  const openAdjust = openAdjustmentRun(runs);

  async function act(key: string, work: () => Promise<unknown>, done: string, next?: PayrollRunStepId) {
    setBusy(key);
    setError(null);
    try {
      const result = await work();
      toast.success(done);
      await onChanged();
      if (next) setStep(next);
      return result;
    } catch (e) {
      setError(apiErrorDetail(e, 'Không thực hiện được thao tác'));
      return undefined;
    } finally {
      setBusy('');
    }
  }

  const spinner = (key: string, icon: ReactNode) => (busy === key ? <Loader2 className="size-3.5 animate-spin" /> : icon);
  const openEmployee = (row: PayrollResultRow) => setDrawer({ id: row.employeeId, name: row.name, tab: 'explain', withRun: true });

  async function payMany(reference: string) {
    const targets = rows.filter((r) => selected.has(r.totalId));
    setBusy('pay-many');
    setError(null);
    const failed: string[] = [];
    for (const row of targets) {
      try {
        await payrollRunsApi.recordPayment(row.totalId, reference);
      } catch (e) {
        failed.push(`${row.name}: ${e instanceof Error ? e.message : 'không ghi nhận được'}`);
      }
    }
    setBusy('');
    setSelected(new Set());
    if (failed.length) setError({ message: `Ghi nhận chi trả không xong cho ${failed.length} người:`, details: failed });
    else toast.success(`Đã ghi nhận chi trả cho ${targets.length} người`);
    await onChanged();
    await loadRun();
  }

  function exportResults() {
    if (!run) return;
    downloadXlsx(`Bang_luong_${period.month}_lan_${run.runNo}.xlsx`, [
      [
        'Nhân viên',
        'Đơn vị',
        'Công hưởng lương',
        'Lương',
        'Phụ cấp',
        'Tăng ca',
        'Tổng thu nhập',
        'Khấu trừ',
        'Thực lĩnh',
        ...(adjustment ? ['Chênh lệch'] : []),
        'Chi trả',
      ],
      ...rows.map((r) => [
        r.name,
        r.unit,
        r.workdays ?? '',
        r.basePay,
        r.allowance,
        r.overtime,
        r.gross,
        r.deductions,
        r.net,
        ...(adjustment ? [r.delta ?? 0] : []),
        r.paid ? 'Đã chi trả' : 'Chưa chi trả',
      ]),
    ]);
  }

  const toggle = (r: PayrollResultRow) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(r.totalId)) next.delete(r.totalId);
      else next.add(r.totalId);
      return next;
    });

  // ---- Nội dung từng bước ----

  const calculateStep = run ? (
    <StepPanel
      title="Tính lương"
      testId="payroll-step-calculate"
      description="Tính từ bảng công đã khoá, hồ sơ lương, chính sách và số nhập của tháng. Bấm một người để xem diễn giải từng khoản."
      actions={
        <>
          {can('hrm.payroll.calculate') ? (
            <Button
              size="sm"
              className="h-8 bg-blue-600 text-[13px] font-semibold text-white hover:bg-blue-700"
              disabled={!editable || Boolean(busy)}
              title={editable ? undefined : 'Bảng lương đang chờ duyệt, đã duyệt hoặc đã chốt thì không tính lại'}
              onClick={() => void act('calc', () => payrollRunsApi.calculate(run.id), 'Đã tính lương')}
            >
              {spinner('calc', <Calculator className="size-3.5" />)}
              {run.status === 'DRAFT' ? 'Tính lương' : 'Tính lại'}
            </Button>
          ) : null}
          {can('hrm.payroll.export') && showResults ? (
            <Button size="sm" variant="outline" className="h-8 text-[13px]" onClick={exportResults}>
              <FileSpreadsheet className="size-3.5" />
              Xuất Excel
            </Button>
          ) : null}
        </>
      }
    >
      {run.status === 'DRAFT' && run.calculatedAt ? (
        <InfoNote tone="amber">Đầu vào đã thay đổi sau lần tính trước (bảng công, số nhập hoặc điều chỉnh). Bấm Tính lương để tính lại.</InfoNote>
      ) : null}
      {run.status === 'REJECTED' ? (
        <InfoNote tone="red">
          Bị trả lại{run.rejectedBy ? ` bởi ${actorText(run.rejectedBy)}` : ''}: {run.rejectionReason ?? ''}. Sửa rồi tính lại và gửi
          duyệt lại.
        </InfoNote>
      ) : null}
      <PayrollResultsTable rows={showResults ? rows : []} loading={loadingRun} adjustment={adjustment} onOpen={openEmployee} />
    </StepPanel>
  ) : null;

  const reviewStep = run ? (
    <StepPanel
      title="Duyệt bảng lương"
      testId="payroll-step-review"
      description={
        requireReview
          ? 'Người tính gửi duyệt; người duyệt (khác người tính) duyệt hoặc trả lại kèm lý do.'
          : 'Công ty không bắt buộc duyệt: có thể chốt ngay sau khi tính. Vẫn gửi duyệt được nếu muốn.'
      }
      actions={
        <>
          {can('hrm.payroll.submit') && run.status === 'CALCULATED' ? (
            <Button
              size="sm"
              className="h-8 bg-blue-600 text-[13px] font-semibold text-white hover:bg-blue-700"
              disabled={Boolean(busy)}
              onClick={() => void act('submit', () => payrollRunsApi.submit(run.id, run.updatedAt), 'Đã gửi duyệt', 'review')}
            >
              {spinner('submit', <Send className="size-3.5" />)}
              Gửi duyệt
            </Button>
          ) : null}
          {can('hrm.payroll.approve') && run.status === 'IN_REVIEW' ? (
            <Button
              size="sm"
              className="h-8 bg-emerald-600 text-[13px] font-semibold text-white hover:bg-emerald-700"
              disabled={Boolean(busy)}
              onClick={() => void act('approve', () => payrollRunsApi.approve(run.id, run.updatedAt), 'Đã duyệt bảng lương', 'finalize')}
            >
              {spinner('approve', <CheckCircle2 className="size-3.5" />)}
              Duyệt
            </Button>
          ) : null}
          {can('hrm.payroll.approve') && ['IN_REVIEW', 'APPROVED'].includes(run.status) ? (
            <Popconfirm
              title={run.status === 'APPROVED' ? 'Thu hồi duyệt và trả lại?' : 'Trả lại bảng lương?'}
              description="Người tính sẽ sửa và tính lại. Bắt buộc ghi lý do."
              reasonRequired
              reasonLabel="Lý do trả lại"
              okText="Trả lại"
              onConfirm={async (reason) => {
                await act('reject', () => payrollRunsApi.reject(run.id, reason ?? '', run.updatedAt), 'Đã trả lại bảng lương', 'calculate');
              }}
            >
              <Button size="sm" variant="outline" className="h-8 border-rose-200 text-[13px] text-rose-700 hover:bg-rose-50" disabled={Boolean(busy)}>
                {spinner('reject', <Undo2 className="size-3.5" />)}
                Từ chối
              </Button>
            </Popconfirm>
          ) : null}
        </>
      }
    >
      <dl className="grid grid-cols-1 gap-2 text-[13px] sm:grid-cols-2" data-testid="payroll-review-trail">
        <div>
          <dt className="text-[12px] text-slate-500">Người tính</dt>
          <dd className="font-semibold">{trail(run.calculatedBy, run.calculatedAt, 'Chưa tính')}</dd>
        </div>
        <div>
          <dt className="text-[12px] text-slate-500">Gửi duyệt</dt>
          <dd className="font-semibold">{trail(run.submittedBy, run.submittedAt, 'Chưa gửi')}</dd>
        </div>
        <div>
          <dt className="text-[12px] text-slate-500">Duyệt</dt>
          <dd className="font-semibold">{trail(run.approvedBy, run.approvedAt, 'Chưa duyệt')}</dd>
        </div>
        {run.rejectionReason ? (
          <div>
            <dt className="text-[12px] text-slate-500">Trả lại gần nhất</dt>
            <dd className="font-semibold text-rose-700">
              {actorText(run.rejectedBy) || '—'}: {run.rejectionReason}
            </dd>
          </div>
        ) : null}
      </dl>
      {run.status === 'DRAFT' || run.status === 'REJECTED' ? (
        <InfoNote>Cần tính lương xong mới gửi duyệt được.</InfoNote>
      ) : run.status === 'IN_REVIEW' && !can('hrm.payroll.approve') ? (
        <InfoNote tone="amber">Đang chờ người có quyền duyệt bảng lương.</InfoNote>
      ) : null}
      {showResults ? <PayrollResultsTable rows={rows} loading={loadingRun} adjustment={adjustment} onOpen={openEmployee} /> : null}
    </StepPanel>
  ) : null;

  const finalized = run?.status === 'FINALIZED';
  const payable = payableRows(rows, adjustment);
  const isPayable = (r: PayrollResultRow) => payable.some((p) => p.totalId === r.totalId);
  const canFinalize = Boolean(run && (run.status === 'APPROVED' || (!requireReview && run.status === 'CALCULATED')));
  const canPay = finalized && can('hrm.payroll.pay');
  const finalizeStep = run ? (
    <StepPanel
      title="Chốt và phát hành"
      testId="payroll-step-finalize"
      description={
        adjustment
          ? 'Chốt lần điều chỉnh lưu chênh lệch so với bản chốt trước; phiếu điều chỉnh và chi trả chỉ gồm phần chênh lệch.'
          : 'Chốt cố định số liệu; sau đó phát hành phiếu lương, xuất file chi trả và ghi nhận chi trả.'
      }
      actions={
        <>
          {can('hrm.payroll.finalize') && !finalized ? (
            <Button
              size="sm"
              className="h-8 bg-violet-600 text-[13px] font-semibold text-white hover:bg-violet-700"
              disabled={!canFinalize || Boolean(busy)}
              title={canFinalize ? undefined : requireReview ? 'Cần duyệt trước khi chốt' : 'Cần tính lương trước khi chốt'}
              onClick={() => setConfirmFinalize(true)}
            >
              {spinner('finalize', <Lock className="size-3.5" />)}
              Chốt bảng lương
            </Button>
          ) : null}
          {can('hrm.payroll.publish') && finalized ? (
            <Button
              size="sm"
              className="h-8 bg-emerald-600 text-[13px] font-semibold text-white hover:bg-emerald-700"
              disabled={Boolean(busy)}
              onClick={() => void act('publish', () => payrollRunsApi.publish(run.id), 'Đã phát hành phiếu lương')}
            >
              {spinner('publish', <Send className="size-3.5" />)}
              {run.payslipCount ? 'Phát hành lại phiếu' : 'Phát hành phiếu lương'}
            </Button>
          ) : null}
          {can('hrm.payroll.export') && finalized ? (
            <>
              <Button
                size="sm"
                variant="outline"
                className="h-8 text-[13px]"
                onClick={() =>
                  void downloadHrmExport(`/payroll-runs/${run.id}/export?kind=payments`).catch((e) =>
                    setError(apiErrorDetail(e, 'Không xuất được file chi trả')),
                  )
                }
              >
                <Download className="size-3.5" />
                Xuất chi trả
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="h-8 text-[13px]"
                onClick={() =>
                  void downloadHrmExport(`/payroll-runs/${run.id}/export?kind=reconciliation`).catch((e) =>
                    setError(apiErrorDetail(e, 'Không xuất được file đối soát')),
                  )
                }
              >
                <Download className="size-3.5" />
                Xuất đối soát
              </Button>
            </>
          ) : null}
          {canPay && selected.size > 0 ? (
            <Popconfirm
              title={`Ghi nhận chi trả cho ${selected.size} người?`}
              description="Nhập mã chứng từ hoặc mã giao dịch ngân hàng dùng chung."
              reasonRequired
              reasonLabel="Mã chứng từ chi trả"
              okText="Ghi nhận"
              okType="primary"
              onConfirm={async (reference) => {
                await payMany(reference ?? '');
              }}
            >
              <Button size="sm" className="h-8 bg-blue-600 text-[13px] font-semibold text-white hover:bg-blue-700" disabled={Boolean(busy)}>
                {spinner('pay-many', <Banknote className="size-3.5" />)}
                Ghi nhận chi trả ({selected.size})
              </Button>
            </Popconfirm>
          ) : null}
        </>
      }
    >
      {finalized ? (
        <dl className="grid grid-cols-1 gap-2 text-[13px] sm:grid-cols-3">
          <div>
            <dt className="text-[12px] text-slate-500">Người chốt</dt>
            <dd className="font-semibold">{trail(run.finalizedBy, run.finalizedAt, '—')}</dd>
          </div>
          <div>
            <dt className="text-[12px] text-slate-500">Phiếu lương</dt>
            <dd className="font-semibold">{run.payslipCount ? `Đã phát hành ${run.payslipCount} phiếu` : 'Chưa phát hành'}</dd>
          </div>
          <div>
            <dt className="text-[12px] text-slate-500">Chi trả</dt>
            <dd className="font-semibold">
              {run.paidCount}/{adjustment ? rows.filter((r) => (r.delta ?? 0) !== 0).length : run.employeeCount} người đã chi trả
            </dd>
          </div>
        </dl>
      ) : (
        <InfoNote tone={canFinalize ? 'blue' : 'slate'}>
          {canFinalize
            ? 'Bảng lương đã sẵn sàng để chốt.'
            : requireReview
              ? 'Cần gửi duyệt và được duyệt trước khi chốt.'
              : 'Cần tính lương trước khi chốt.'}
        </InfoNote>
      )}
      {showResults ? (
        <PayrollResultsTable
          rows={rows}
          loading={loadingRun}
          adjustment={adjustment}
          showPayment={finalized}
          onOpen={openEmployee}
          selection={canPay ? { selected, canSelect: isPayable, onToggle: toggle } : undefined}
          extra={
            canPay
              ? {
                  label: 'Ghi nhận',
                  width: 120,
                  render: (r) =>
                    isPayable(r) ? (
                      <span onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()} role="presentation">
                        <Popconfirm
                          title={`Ghi nhận chi trả cho ${r.name}?`}
                          reasonRequired
                          reasonLabel="Mã chứng từ chi trả"
                          okText="Ghi nhận"
                          okType="primary"
                          onConfirm={async (reference) => {
                            await act('pay', () => payrollRunsApi.recordPayment(r.totalId, reference ?? ''), `Đã ghi nhận chi trả cho ${r.name}`);
                            await loadRun();
                          }}
                        >
                          <Button size="xs" variant="outline" aria-label={`Ghi nhận chi trả cho ${r.name}`}>
                            Ghi nhận
                          </Button>
                        </Popconfirm>
                      </span>
                    ) : null,
                }
              : undefined
          }
        />
      ) : null}
    </StepPanel>
  ) : null;

  return (
    <div className="space-y-3 @container" data-testid="payroll-period-detail">
      <div className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
        <div className="min-w-0 space-y-1">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1 text-[12px] font-semibold text-blue-700 hover:underline"
          >
            <ArrowLeft className="size-3.5" />
            Danh sách bảng lương
          </button>
          <h2 className="text-lg font-bold text-slate-900">Bảng lương {payrollMonthText(period.month).toLowerCase()}</h2>
          <p className="text-[12px] text-slate-500">
            Kỳ {dateVn(period.fromDate)} – {dateVn(period.toDate)}
            {period.paymentDate ? ` · chi trả dự kiến ${dateVn(period.paymentDate)}` : ''}
          </p>
          {run ? (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <StatusPill tone={runStatusTone(run.status)}>{runStatusLabel(run.status)}</StatusPill>
              {adjustment ? <StatusPill tone="amber">Lần điều chỉnh sau chốt</StatusPill> : null}
              {run.employeeCount ? (
                <span className="text-[12px] text-slate-600">
                  {run.employeeCount} người · thực lĩnh {money(run.totalNet)}
                </span>
              ) : null}
            </div>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {runs.length > 1 ? (
            <div className="w-64 max-w-full">
              <SearchableSelect
                height={34}
                clearable={false}
                value={run?.id ?? ''}
                onChange={(v) => v && setRunId(v)}
                options={[...runs].sort((a, b) => b.runNo - a.runNo).map((r) => ({ value: r.id, label: runOptionLabel(r) }))}
              />
            </div>
          ) : null}
          {full && can('hrm.payroll.reopen') && finalizedLatest && !openAdjust && run?.id === finalizedLatest.id ? (
            <Popconfirm
              title="Mở lần điều chỉnh sau chốt?"
              description="Bản đã chốt giữ nguyên. Lần điều chỉnh đi lại các bước; chỉ chi/thu phần chênh lệch."
              reasonRequired
              reasonLabel="Lý do điều chỉnh"
              okText="Mở điều chỉnh"
              okType="warning"
              placement="bottom-end"
              onConfirm={async (reason) => {
                const created = (await act(
                  'reopen',
                  () => payrollRunsApi.openAdjustment(finalizedLatest.id, reason ?? ''),
                  'Đã mở lần điều chỉnh',
                )) as { id?: string } | undefined;
                if (created?.id) setRunId(created.id);
              }}
            >
              <Button size="sm" variant="outline" className="h-8 text-[13px]" disabled={Boolean(busy)}>
                {spinner('reopen', <RotateCcw className="size-3.5" />)}
                Mở điều chỉnh
              </Button>
            </Popconfirm>
          ) : null}
          {full && can('hrm.payroll.run.cancel') && run && EDITABLE.includes(run.status) ? (
            <Popconfirm
              title={adjustment ? 'Huỷ lần điều chỉnh?' : 'Huỷ lần tính này?'}
              description="Lần tính bị huỷ vẫn giữ trong lịch sử."
              reasonRequired
              reasonLabel="Lý do huỷ"
              okText="Huỷ lần tính"
              placement="bottom-end"
              onConfirm={async (reason) => {
                await act('cancel', () => payrollRunsApi.cancel(run.id, reason ?? '', run.updatedAt), 'Đã huỷ lần tính');
              }}
            >
              <Button size="sm" variant="outline" className="h-8 border-rose-200 text-[13px] text-rose-700 hover:bg-rose-50" disabled={Boolean(busy)}>
                <XCircle className="size-3.5" />
                Huỷ lần tính
              </Button>
            </Popconfirm>
          ) : null}
        </div>
      </div>

      <ErrorBox error={error} />

      {!run ? (
        <StepPanel title="Chưa có lần tính" testId="payroll-no-run">
          <InfoNote>Kỳ lương này chưa có lần tính đang dùng.</InfoNote>
          {full && can('hrm.payroll.calculate') && !['LOCKED', 'PAID'].includes(period.status) ? (
            <Button
              size="sm"
              className="h-8 w-fit bg-blue-600 text-[13px] font-semibold text-white hover:bg-blue-700"
              disabled={Boolean(busy)}
              onClick={() => void act('create-run', () => payrollRunsApi.createRun(period.id), 'Đã tạo lần tính', 'check')}
            >
              {spinner('create-run', <Plus className="size-3.5" />)}
              Tạo lần tính
            </Button>
          ) : null}
        </StepPanel>
      ) : full ? (
        <>
          <RunStepper selected={step} stateOf={(s) => runStepState(s, run.status, requireReview)} onSelect={setStep} />
          {step === 'check' ? (
            <PrecheckStep
              periodId={period.id}
              onGoInputs={() => setStep('inputs')}
              onOpenSalary={(e) => setDrawer({ id: e.id, name: e.name, tab: 'record', withRun: false })}
            />
          ) : null}
          {/* Giữ bảng nhập khi chuyển bước để không mất số đang gõ dở. */}
          <div hidden={step !== 'inputs'}>
            <InputsStep month={period.month} onSaved={() => void onChanged()} />
          </div>
          {step === 'calculate' ? calculateStep : null}
          {step === 'review' ? reviewStep : null}
          {step === 'finalize' ? finalizeStep : null}
        </>
      ) : (
        <StepPanel
          title="Kết quả lương đã chốt"
          testId="payroll-unit-results"
          description="Bạn xem bảng lương đã chốt của nhân viên thuộc phạm vi quản lý. Bấm một người để xem các khoản và hồ sơ lương."
        >
          <PayrollResultsTable rows={rows} loading={loadingRun} adjustment={adjustment} showPayment onOpen={openEmployee} />
        </StepPanel>
      )}

      {drawer ? (
        <EmployeePayrollDrawer
          employee={{ id: drawer.id, name: drawer.name }}
          runId={drawer.withRun ? run?.id : undefined}
          items={items}
          runEditable={editable && full}
          initialTab={drawer.tab}
          onChanged={() => void onChanged().then(loadRun)}
          onClose={() => setDrawer(null)}
        />
      ) : null}

      {confirmFinalize && run ? (
        <FinalizeConfirmDialog
          runId={run.id}
          adjustment={adjustment}
          onClose={() => setConfirmFinalize(false)}
          onConfirm={async () => {
            await act('finalize', () => payrollRunsApi.finalize(run.id), 'Đã chốt bảng lương', 'finalize');
          }}
        />
      ) : null}
    </div>
  );
}
