'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Printer, Calendar, AlertTriangle, UserCheck, ArrowDownRight, ArrowUpRight, FilePen, MessageSquareText } from 'lucide-react';
import type { HrmPayslip, HrmPayslipLine } from '@enterprise-platform/contracts-hrm';
import { formatDate } from '@enterprise-platform/shared-ui';
import { hrmFetch } from '../hrm-api';
import {
  formatSignedVnd,
  groupPayslipLines,
  isAdjustmentPayslip,
  isDeductionLine,
  orderPayslips,
} from '../payslip-view';
import { Button } from '../ui/button';
import { Badge } from '../ui/badge';
import { HubTabsSlot } from '../ui/hrm-tab-hub';
import { feedbackStatusText, PayslipFeedbackPanel } from '../ui/payslip-feedback-panel';
import { PenaltyEventsDetails } from '../ui/penalty-events-details';

type Snapshot = {
  period?: {
    periodCode: string;
    fromDate: string;
    toDate: string;
    paymentDate: string;
    runNo?: number;
  };
  total: {
    full_name: string;
    employee_code: string;
    gross_salary: string;
    net_salary: string;
  };
  salaryProfiles?: {
    baseSalary: number;
    currency: string;
    effectiveFrom: string;
    effectiveTo: string | null;
  }[];
  items: { description: string; amount: string }[];
};

type AdjustmentTotal = { net_salary?: number | string; full_net_salary?: number | string };

const money = (value: unknown) => `${Number(value ?? 0).toLocaleString('vi-VN')} đ`;

/** Một nhóm dòng (Thu nhập hoặc Khấu trừ) của phiếu có `lines`. */
function LineGroup({
  title,
  lines,
  total,
  adjustment,
  testId,
}: {
  title: string;
  lines: readonly HrmPayslipLine[];
  total: number;
  adjustment: boolean;
  testId: string;
}) {
  if (!lines.length) return null;
  return (
    <section aria-label={title} data-testid={testId} className="space-y-1">
      <div className="flex items-center justify-between px-3 py-1 text-xs font-bold uppercase tracking-wider text-slate-500">
        <span>{title}</span>
        <span className="font-mono normal-case">{adjustment ? formatSignedVnd(total) : money(total)}</span>
      </div>
      <div className="divide-y divide-slate-100 rounded-lg border border-slate-100">
        {lines.map((line, i) => {
          const deduction = isDeductionLine(line);
          return (
            <div key={`${line.name}-${i}`} className="flex items-start justify-between gap-3 px-3.5 py-2.5 text-xs">
              <span className="min-w-0">
                <span className="block text-slate-800">{line.name}</span>
                {line.explanation ? <span className="block text-[12px] text-slate-500">{line.explanation}</span> : null}
                {line.penaltyEvents?.length ? <PenaltyEventsDetails events={line.penaltyEvents} label={line.name} /> : null}
              </span>
              {adjustment ? (
                <span
                  className={`flex shrink-0 items-center gap-1 font-mono font-semibold ${
                    line.change === 'DECREASE' ? 'text-red-700' : 'text-emerald-700'
                  }`}
                >
                  {line.change === 'DECREASE' ? (
                    <ArrowDownRight aria-hidden="true" className="size-3.5" />
                  ) : (
                      <ArrowUpRight aria-hidden="true" className="size-3.5" />
                    )}
                    <span className="sr-only">{line.change === 'DECREASE' ? 'Giảm' : 'Tăng'}</span>
                    {formatSignedVnd(line.delta ?? (line.change === 'DECREASE' ? -line.amount : line.amount))}
                  </span>
                ) : (
                <strong className={`shrink-0 font-mono ${deduction ? 'text-red-700' : 'text-slate-900'}`}>
                  {deduction ? '−' : ''}
                  {money(line.amount)}
                </strong>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

export default function PayslipsScreen() {
  const [rows, setRows] = useState<HrmPayslip[]>([]);
  const [selected, setSelected] = useState('');
  const [error, setError] = useState('');
  // Khung trao đổi với HR: mở khi bấm nút trên phiếu hoặc khi phiếu đã có trao đổi.
  const [chatFor, setChatFor] = useState('');

  useEffect(() => {
    let active = true;
    hrmFetch<{ data: HrmPayslip[] }>('/my-payslips')
      .then((r) => {
        if (active) {
          setRows(r.data);
          const target = new URLSearchParams(window.location.search).get('selected');
          setSelected(r.data.find((row) => row.id === target)?.id ?? r.data[0]?.id ?? '');
        }
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, []);

  // Nhân viên mở phiếu: báo đã xem (lỗi thì bỏ qua, không ảnh hưởng việc xem hay in).
  const viewedRef = useRef(new Set<string>());
  useEffect(() => {
    const row = rows.find((r) => r.id === selected);
    if (!row || row.status !== 'PUBLISHED' || viewedRef.current.has(row.id)) return;
    viewedRef.current.add(row.id);
    hrmFetch(`/my-payslips/${row.id}/viewed`, { method: 'POST' })
      .then(() => setRows((list) => list.map((r) => (r.id === row.id && r.status === 'PUBLISHED' ? { ...r, status: 'VIEWED' } : r))))
      .catch(() => undefined);
  }, [rows, selected]);

  const ordered = useMemo(() => orderPayslips(rows), [rows]);
  const current = rows.find((r) => r.id === selected);
  const snapshot = current?.snapshotJson as unknown as Snapshot | undefined;
  const lines = current?.lines?.length ? current.lines : null;
  const adjustment = current ? isAdjustmentPayslip(current) : false;
  const groups = lines ? groupPayslipLines(lines, adjustment) : null;
  const basePayslip = adjustment && current?.adjustsPayslipId ? rows.find((r) => r.id === current.adjustsPayslipId) : undefined;
  const adjustmentsOfCurrent = current && !adjustment ? rows.filter((r) => isAdjustmentPayslip(r) && r.adjustsPayslipId === current.id) : [];
  const adjustmentTotal = snapshot?.total as unknown as AdjustmentTotal | undefined;

  return (
    <div className="space-y-6 max-w-[1600px] mx-auto">
      {/* 1. Tiêu đề: tên trang, thanh tab Hồ sơ / Phiếu lương và nút in */}
      <div className="flex flex-wrap items-start justify-between gap-3 print:hidden">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900">
            Phiếu lương của tôi
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <HubTabsSlot />
          <Button
            onClick={() => window.print()}
            size="sm"
            className="h-9 gap-1.5 text-xs font-semibold"
          >
            <Printer className="size-3.5" />
            <span>In / Lưu PDF</span>
          </Button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-red-200 bg-red-50 p-4 text-xs font-semibold text-red-700 shadow-xs flex items-center gap-2 print:hidden"
        >
          <AlertTriangle className="size-4 shrink-0 text-red-600" />
          <span>{error}</span>
        </div>
      )}

      {/* 2. Master-Detail Layout */}
      <div className="grid gap-5 lg:grid-cols-[280px_minmax(0,1fr)]">
        {/* Left Aside: Payslips list */}
        <aside className="rounded-xl border border-slate-200 bg-white shadow-xs p-3 flex flex-col print:hidden max-h-[calc(100vh-220px)]">
          <div className="px-2 py-1.5 mb-2 border-b border-slate-100 flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
              Kỳ nhận lương ({rows.length})
            </span>
          </div>
          <div className="space-y-1.5 overflow-y-auto pr-1">
            {rows.length === 0 ? (
              <p className="text-xs text-slate-400 p-2 text-center">Chưa có phiếu lương được phát hành.</p>
            ) : (
              ordered.map((r) => {
                const isActive = r.id === selected;
                const isAdjustment = isAdjustmentPayslip(r);
                const attached = isAdjustment && !!r.adjustsPayslipId && rows.some((x) => x.id === r.adjustsPayslipId);
                return (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => setSelected(r.id)}
                    className={`text-left rounded-lg p-2.5 transition-all text-xs border ${attached ? 'ml-3 w-[calc(100%-0.75rem)] border-l-2 border-l-amber-300' : 'w-full'} ${
                      isActive
                        ? 'bg-blue-50/80 border-blue-200 text-blue-900 shadow-xs font-medium'
                        : 'border-transparent hover:bg-slate-50 text-slate-700'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1 mb-1">
                      <span className="font-semibold break-all">{r.payslipNo}</span>
                      {isAdjustment ? (
                        <Badge className="bg-amber-50 text-amber-800 border-amber-200 text-[12px]">Phiếu điều chỉnh</Badge>
                      ) : (
                        <Badge className="bg-emerald-50 text-emerald-700 border-emerald-200 text-[12px]">
                          {r.status === 'PUBLISHED' ? 'Mới' : 'Đã phát hành'}
                        </Badge>
                      )}
                    </div>
                    <span className="text-[12px] text-slate-500 flex items-center gap-1">
                      <Calendar className="size-3 text-slate-400" />
                      {formatDate(r.issuedAt)}
                    </span>
                    {r.feedback?.status ? (
                      <span className={`mt-0.5 block text-[12px] ${r.feedback.status === 'OPEN' ? 'text-amber-700' : 'text-emerald-700'}`}>
                        {feedbackStatusText(r.feedback.status, 'EMPLOYEE')}
                      </span>
                    ) : null}
                  </button>
                );
              })
            )}
          </div>
        </aside>

        {/* Right Section: Payslip Sheet */}
        <div>
          {snapshot && !lines && (!snapshot.total || !Array.isArray(snapshot.items)) && (
            <div className="rounded-xl border border-slate-200 bg-white p-6 text-xs text-slate-500 text-center">
              Phiếu lương cũ chưa có chi tiết chuẩn hóa. Vui lòng liên hệ kế toán để đối chiếu.
            </div>
          )}

          {snapshot?.total && (lines || Array.isArray(snapshot.items)) && (
            <article className="rounded-xl border border-slate-200 bg-white p-6 shadow-xs space-y-6">
              {/* Header Info */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-5 border-b border-slate-200">
                <div className="flex items-center gap-3">
                  <div className="size-11 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center font-bold">
                    <UserCheck className="size-6" />
                  </div>
                  <div>
                    <h2 className="text-lg font-bold text-slate-900">
                      {snapshot.total.full_name}
                    </h2>
                    <p className="text-xs font-mono text-slate-500">
                      Mã NV: {snapshot.total.employee_code}
                    </p>
                  </div>
                </div>
                {current && (current.feedback?.canSend || (current.feedback?.count ?? 0) > 0) ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setChatFor(current.id)}
                    className="h-8 gap-1.5 text-xs print:hidden sm:order-last"
                  >
                    <MessageSquareText className="size-3.5" />
                    Trao đổi với HR
                  </Button>
                ) : null}
                {current && (
                  <div className="text-right">
                    <span className="text-xs font-bold text-slate-900 block">{current.payslipNo}</span>
                    <span className="text-[12px] text-slate-500 block">
                      Ngày phát hành: {formatDate(current.issuedAt)}
                    </span>
                    {snapshot.period && (
                      <span className="inline-block mt-1 font-mono text-[12px] px-2 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200">
                        Kỳ: {snapshot.period.periodCode} ({formatDate(snapshot.period.fromDate)} → {formatDate(snapshot.period.toDate)})
                      </span>
                    )}
                  </div>
                )}
              </div>

              {/* Mức lương áp dụng trong kỳ */}
              {Array.isArray(snapshot.salaryProfiles) && snapshot.salaryProfiles.length > 0 && (
                <div className="rounded-xl border border-blue-100 bg-blue-50/50 p-3.5 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold uppercase tracking-wider text-blue-900">
                      Mức lương áp dụng trong kỳ ({snapshot.salaryProfiles.length} giai đoạn)
                    </span>
                  </div>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {snapshot.salaryProfiles.map((sp, idx) => (
                      <div
                        key={idx}
                        className="rounded-lg bg-white border border-blue-200/80 p-2.5 text-xs shadow-2xs flex items-center justify-between"
                      >
                        <div>
                          <div className="font-semibold text-slate-900 font-mono">
                            {Number(sp.baseSalary).toLocaleString('vi-VN')} {sp.currency}
                          </div>
                          <div className="text-[12px] text-slate-500 mt-0.5">
                            Hiệu lực: {formatDate(sp.effectiveFrom)} → {sp.effectiveTo ? formatDate(sp.effectiveTo) : 'Hiện tại'}
                          </div>
                        </div>
                        <Badge className="bg-blue-50 text-blue-700 border-blue-200 text-[12px]">
                          Giai đoạn #{idx + 1}
                        </Badge>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Phiếu điều chỉnh: chỉ phần chênh lệch so với phiếu trước */}
              {adjustment && (
                <div
                  role="note"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50/70 p-3 text-xs text-amber-900"
                >
                  <span className="flex items-center gap-1.5">
                    <FilePen aria-hidden="true" className="size-4 shrink-0" />
                    <span>
                      <strong>Phiếu điều chỉnh</strong>: chỉ ghi phần tăng, giảm so với phiếu lương đã nhận của kỳ này.
                    </span>
                  </span>
                  {basePayslip && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setSelected(basePayslip.id)}
                      className="h-8 text-xs print:hidden"
                    >
                      Xem phiếu gốc
                    </Button>
                  )}
                </div>
              )}
              {adjustmentsOfCurrent.length > 0 && (
                <div
                  role="note"
                  className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-200 bg-amber-50/70 p-3 text-xs text-amber-900 print:hidden"
                >
                  <span>Kỳ này đã có {adjustmentsOfCurrent.length} phiếu điều chỉnh sau khi chốt lương.</span>
                  {adjustmentsOfCurrent.map((a, i) => (
                    <Button key={a.id} type="button" variant="outline" size="sm" onClick={() => setSelected(a.id)} className="h-8 text-xs">
                      Xem phiếu điều chỉnh{adjustmentsOfCurrent.length > 1 ? ` ${i + 1}` : ''}
                    </Button>
                  ))}
                </div>
              )}

              {/* Phiếu có dòng chuẩn hoá: Thu nhập, Khấu trừ, Thực lĩnh */}
              {lines && groups && (
                <div className="space-y-4" data-testid="payslip-lines">
                  <LineGroup title="Thu nhập" lines={groups.earnings} total={groups.totalEarnings} adjustment={adjustment} testId="payslip-earnings" />
                  <LineGroup title="Khấu trừ" lines={groups.deductions} total={groups.totalDeductions} adjustment={adjustment} testId="payslip-deductions" />
                </div>
              )}

              {/* Items Table / Breakdown (phiếu cũ chưa có dòng chuẩn hoá) */}
              {!lines && Array.isArray(snapshot.items) && (
                <div className="space-y-1">
                  <div className="flex justify-between items-center text-xs font-bold uppercase tracking-wider text-slate-400 px-3 py-1">
                    <span>Khoản mục lương & phụ cấp</span>
                    <span>Số tiền (VND)</span>
                  </div>
                  <div className="divide-y divide-slate-100 rounded-lg border border-slate-100">
                    {snapshot.items.map((item, i) => (
                      <div
                        key={i}
                        className="flex items-center justify-between text-xs px-3.5 py-2.5 hover:bg-slate-50/50 transition-colors"
                      >
                        <span className="text-slate-700">{item.description}</span>
                        <strong className="text-slate-900 font-mono">
                          {Number(item.amount).toLocaleString('vi-VN')} đ
                        </strong>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Net salary card */}
              {adjustment ? (
                <div
                  data-testid="payslip-net"
                  className="bg-amber-50/70 border border-amber-200 p-4 rounded-xl flex flex-wrap items-center justify-between gap-2"
                >
                  <div>
                    <span className="text-xs font-bold text-amber-900 uppercase tracking-wider block">Thực lĩnh chênh lệch</span>
                    {adjustmentTotal?.full_net_salary != null && (
                      <span className="text-[12px] text-amber-800">
                        Thực lĩnh sau điều chỉnh: {money(adjustmentTotal.full_net_salary)}
                      </span>
                    )}
                  </div>
                  <span className="text-2xl font-extrabold text-amber-800 font-mono">
                    {formatSignedVnd(Number(adjustmentTotal?.net_salary ?? 0))}
                  </span>
                </div>
              ) : (
                <div data-testid="payslip-net" className="bg-emerald-50/70 border border-emerald-200 p-4 rounded-xl flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="text-xs font-bold text-emerald-800 uppercase tracking-wider block">
                      Thực lĩnh chuyển khoản (Net)
                    </span>
                    <span className="text-[12px] text-emerald-600">
                      Đã bao gồm đầy đủ các khoản giảm trừ và thuế TNCN
                    </span>
                  </div>
                  <span className="text-2xl font-extrabold text-emerald-700 font-mono">
                    {Number(snapshot.total.net_salary).toLocaleString('vi-VN')} đ
                  </span>
                </div>
              )}
            </article>
          )}

          {current && snapshot?.total && (chatFor === current.id || (current.feedback?.count ?? 0) > 0) ? (
            <div className="mt-4">
              <PayslipFeedbackPanel
                payslipId={current.id}
                side="EMPLOYEE"
                autoFocus={chatFor === current.id}
                onChanged={(thread) =>
                  setRows((list) =>
                    list.map((r) =>
                      r.id === thread.payslipId
                        ? { ...r, feedback: { status: thread.status, count: thread.count, deadline: thread.deadline, canSend: thread.canSend } }
                        : r,
                    ),
                  )
                }
              />
            </div>
          ) : null}

          {!snapshot && rows.length > 0 && (
            <div className="rounded-xl border border-slate-200 bg-white p-12 text-xs text-slate-400 text-center">
              Chọn một phiếu lương ở danh sách bên trái để xem chi tiết.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
