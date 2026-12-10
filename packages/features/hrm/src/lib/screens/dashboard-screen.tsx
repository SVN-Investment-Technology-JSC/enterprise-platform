'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { HRM_ASSISTANT_ACTIONS } from '@enterprise-platform/contracts-hrm';
import { assistantActionKeys, useAssistantSaved } from '@enterprise-platform/feature-module-shell';
import {
  Inbox,
  Loader2,
  RefreshCw,
  Workflow,
} from 'lucide-react';
import { HrmApiError, hrmFetch } from '../hrm-api';
import { newUuid } from '../hrm-uuid';
import {
  approvalHref,
  approvalListPath,
  isPendingStatus,
  PROCEDURE_INSTANCES_PATH,
} from '../hrm-approval-kinds';
import { actingAllowsDecision, directActingIndex, type DirectApproverEntry } from '../direct-approver-view';
import { dashboardPlan, formatShiftWindow } from '../hrm-dashboard-access';
import { acquirePosition } from '../hrm-geolocation';
import { useHrmPermissions } from '../hrm-permissions';
import { Button } from '../ui/button';
import {
  HeroBanner,
  KpiStrip,
  LeaveCard,
  MonthStrip,
  MonthTotals,
  MyRequests,
  NotificationsCard,
  PayslipCard,
  PunchCard,
  QuickActions,
  type PunchProps,
} from '../ui/dashboard/my-dashboard';
import { useMyDashboard } from '../ui/dashboard/use-my-dashboard';

/** Thẻ "Chấm công hôm nay" trên Bàn làm việc đang ẩn; đặt true để hiện lại (nút vào ca, ra ca và logic chấm công vẫn giữ nguyên). */
const SHOW_PUNCH_CARD = false;

type TimeContext = {
  employeeId: string;
  workDate: string;
  timezone: string;
  requireGps: boolean;
  maxGpsAccuracyMeters?: number;
  shift: {
    window: {
      start: string;
      end: string;
      graceLateMinutes: number;
      graceEarlyMinutes: number;
    };
  } | null;
};

type Section<T> =
  | { status: 'idle' }
  | { status: 'ok'; data: T }
  | { status: 'forbidden' }
  | { status: 'error'; message: string };

const idle = { status: 'idle' } as const;

async function settle<T>(fn: () => Promise<T>): Promise<Section<T>> {
  try {
    return { status: 'ok', data: await fn() };
  } catch (e) {
    if (e instanceof HrmApiError && e.status === 403) {
      return { status: 'forbidden' };
    }
    return {
      status: 'error',
      message: e instanceof Error ? e.message : 'Không tải được dữ liệu',
    };
  }
}

const FORBIDDEN_TEXT = 'Không có quyền xem';
const HRM_ACTION_KEYS = assistantActionKeys(HRM_ASSISTANT_ACTIONS);

export default function HrmDashboardPage() {
  const permissions = useHrmPermissions();
  const { actions } = permissions;
  const actionKey = actions.join('|');
  const plan = useMemo(
    () => dashboardPlan(actionKey ? actionKey.split('|') : []),
    [actionKey],
  );
  // Khóa ổn định theo danh sách endpoint: chỉ tải lại khi tập quyền ảnh hưởng thay đổi.
  const planKey = plan.endpoints.join('|');

  const [context, setContext] = useState<Section<TimeContext>>(idle);
  const [counts, setCounts] = useState<Record<string, Section<number>>>({});
  const [loadingAll, setLoadingAll] = useState(false);

  const [punchBusy, setPunchBusy] = useState(false);
  const [punchMessage, setPunchMessage] = useState('');
  const [punchError, setPunchError] = useState('');
  const eventKey = useRef<string | null>(null);
  const requestId = useRef(0);

  const load = useCallback(async () => {
    const id = ++requestId.current;
    const current = () => id === requestId.current;
    setLoadingAll(true);
    const jobs: Promise<void>[] = [];
    if (plan.personal) {
      jobs.push(
        settle(async () => {
          const res = await hrmFetch<{ data: TimeContext }>(
            '/my-attendance-context',
          );
          return res.data;
        }).then((s) => {
          if (current()) setContext(s);
        }),
      );
    }
    // Đơn thuộc QLTT khác (nhân viên đang được điều động): quản lý cũ vẫn xem được ở "Đơn từ cần xử lý" nhưng không đếm vào
    // "chờ tôi duyệt" — cùng luật và cùng nguồn với màn duyệt để hai số luôn khớp.
    const actingJob = plan.approvals.length
      ? Promise.resolve(hrmFetch<{ data: DirectApproverEntry[] }>('/request-direct-approvers')).then(
          (res) => directActingIndex(res?.data),
          () => new Map<string, string>(),
        )
      : Promise.resolve(new Map<string, string>());
    const approveAll = permissions.can('hrm.request.approve.all');
    for (const source of plan.approvals) {
      jobs.push(
        settle(async () => {
          const [res, acting] = await Promise.all([
            hrmFetch<{ data: { id?: string; status: string }[] }>(approvalListPath(source)),
            actingJob,
          ]);
          return res.data.filter(
            (r) =>
              isPendingStatus(r.status) &&
              (!r.id || actingAllowsDecision(acting, r.id, permissions.userId, approveAll)),
          ).length;
        }).then((s) => {
          if (current()) setCounts((prev) => ({ ...prev, [source.kind]: s }));
        }),
      );
    }
    await Promise.all(jobs);
    if (current()) setLoadingAll(false);
  }, [planKey, permissions.userId]);

  useEffect(() => {
    if (!planKey) return;
    void load();
    return () => {
      requestId.current++;
    };
  }, [planKey, load]);

  async function handlePunch(kind: 'check-in' | 'check-out') {
    if (punchBusy) return;
    setPunchBusy(true);
    setPunchError('');
    setPunchMessage('');
    try {
      const ctx = context.status === 'ok' ? context.data : null;
      let position: Record<string, number> = {};
      if (ctx?.requireGps) {
        setPunchMessage('Đang xác định vị trí…');
        const gps = await acquirePosition({
          maxAccuracy: ctx.maxGpsAccuracyMeters ?? 100,
          onProgress: (fix) => setPunchMessage(`Đang xác định vị trí… hiện ±${Math.round(fix.accuracy)} m`),
        });
        position = { latitude: gps.latitude, longitude: gps.longitude, accuracy: gps.accuracy };
        setPunchMessage('');
      }
      eventKey.current ||= newUuid();
      await hrmFetch(`/attendance/${kind}`, {
        method: 'POST',
        body: JSON.stringify({
          ...position,
          externalEventId: eventKey.current,
        }),
      });
      eventKey.current = null;
      const nowStr = new Date().toLocaleTimeString('vi-VN', {
        hour: '2-digit',
        minute: '2-digit',
      });
      setPunchMessage(
        kind === 'check-in'
          ? `Đã ghi nhận lượt vào lúc ${nowStr}.`
          : `Đã ghi nhận lượt ra lúc ${nowStr}.`,
      );
    } catch (e) {
      setPunchError(
        e instanceof Error ? e.message : 'Không ghi nhận được chấm công',
      );
    } finally {
      setPunchBusy(false);
    }
  }

  const ctx = context.status === 'ok' ? context.data : null;
  const shiftText =
    context.status === 'ok'
      ? (formatShiftWindow(ctx?.shift?.window, ctx?.timezone) ?? 'Chưa phân ca')
      : context.status === 'idle'
        ? '—'
        : 'Không xác định';
  const hasShift = Boolean(ctx?.shift);
  const showApprovals = plan.approvals.length > 0;
  const showRight = showApprovals;
  const nothingToShow = !plan.personal && !showRight;

  // Card Trợ lý vừa gửi đơn: tải lại phần cá nhân (đơn của tôi, quỹ phép) như khi tự gửi.
  const [assistantRevision, setAssistantRevision] = useState(0);
  useAssistantSaved(HRM_ACTION_KEYS, () => setAssistantRevision((value) => value + 1));
  const my = useMyDashboard({
    enabled: plan.personal,
    canSeePayslip: plan.canSeePayslip,
    reloadKey: assistantRevision,
  });
  const todayDay = my.employee?.days[my.today];
  const punch: PunchProps = {
    workDate: ctx?.workDate || my.today,
    shiftName: todayDay?.shiftName ?? null,
    shiftText,
    requireGps: Boolean(ctx?.requireGps),
    hasShift,
    canPunch: plan.canPunch,
    busy: punchBusy,
    message: punchMessage,
    error: punchError,
    contextError:
      context.status === 'error' ? context.message : context.status === 'forbidden' ? FORBIDDEN_TEXT : '',
    onPunch: (kind) => void handlePunch(kind),
  };

  return (
    <div className="mx-auto max-w-[1600px] space-y-4 pb-6">
      {nothingToShow && (
        <div role="status" className="rounded-2xl border border-slate-200 bg-white p-6 text-sm text-slate-600 shadow-xs">
          Tài khoản chưa được cấp quyền dùng chức năng nào trên Bàn làm việc.
        </div>
      )}
      <h1 className="sr-only">Bàn làm việc</h1>

      {plan.personal && (
        <>
          <div>
            <HeroBanner displayName={permissions.displayName} />
            <KpiStrip data={my} hasShift={hasShift} />
          </div>
          {my.notice && !my.loading ? (
            <p role="status" className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-600">
              {my.notice}
            </p>
          ) : null}
          {my.error && !my.loading ? (
            <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">
              {my.error}
            </p>
          ) : null}
          <div className="grid items-start gap-4 xl:grid-cols-12">
            <div className="grid gap-4 md:grid-cols-9 xl:col-span-9">
              {SHOW_PUNCH_CARD ? (
                <div className="md:col-span-6">
                  <PunchCard punch={punch} data={my} />
                </div>
              ) : null}
              <div className={SHOW_PUNCH_CARD ? 'md:col-span-3' : 'md:col-span-9'}>
                <LeaveCard data={my} />
              </div>
              <div className="md:col-span-6">
                <MonthStrip data={my} />
              </div>
              <div className="md:col-span-3">
                <MonthTotals data={my} />
              </div>
              <div className={plan.canSeePayslip ? 'md:col-span-5' : 'md:col-span-9'}>
                <MyRequests data={my} />
              </div>
              {plan.canSeePayslip && (
                <div className="md:col-span-4">
                  <PayslipCard data={my} />
                </div>
              )}
            </div>
            <div className="space-y-4 xl:col-span-3">
              <QuickActions />
              <NotificationsCard />
            </div>
          </div>
        </>
      )}

      {showRight && (
        <div className="space-y-3 pt-2">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-[16px] font-bold text-slate-900">Công việc quản lý</h2>
            <Button
              variant="outline"
              size="sm"
              disabled={loadingAll || !planKey}
              onClick={() => void load()}
              className="shrink-0 text-xs text-slate-600 hover:text-slate-900"
            >
              {loadingAll ? <Loader2 className="mr-1.5 size-3.5 animate-spin" /> : <RefreshCw className="mr-1.5 size-3.5" />}
              Làm mới
            </Button>
          </div>
          <div className="grid items-start gap-5 lg:grid-cols-12">
        {showRight && (
          <div
            className="space-y-4 lg:col-span-12"
          >
            {showApprovals && (
              <section
                aria-label="Cần xử lý"
                className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <div className="size-7 rounded-lg bg-amber-50 text-amber-600 flex items-center justify-center">
                      <Inbox className="size-4" />
                    </div>
                    <h2 className="text-sm font-bold text-slate-900">Cần xử lý</h2>
                  </div>
                  <div className="flex items-center gap-2">
                    <Link
                      href="/approvals"
                      className="text-xs font-semibold text-blue-600 hover:underline"
                    >
                      Mở Đơn từ cần xử lý
                    </Link>
                    <a
                      href={PROCEDURE_INSTANCES_PATH}
                      className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 hover:text-indigo-700"
                    >
                      <Workflow className="size-3.5" />
                      <span>Theo dõi quy trình</span>
                    </a>
                  </div>
                </div>
                <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
                  {plan.approvals.map((source) => {
                    const section = counts[source.kind] ?? idle;
                    return (
                      <Link
                        key={source.kind}
                        href={approvalHref(source)}
                        className="rounded-lg border border-slate-200 p-3 hover:border-amber-300 hover:bg-amber-50/40 transition-colors flex items-center justify-between gap-2"
                      >
                        <span className="text-xs font-semibold text-slate-800">
                          {source.label}
                        </span>
                        {section.status === 'ok' ? (
                          <span
                            className={`font-mono text-lg font-bold ${section.data > 0 ? 'text-amber-700' : 'text-slate-400'}`}
                          >
                            {section.data}
                          </span>
                        ) : section.status === 'forbidden' ? (
                          <span className="text-[12px] text-slate-500">
                            {FORBIDDEN_TEXT}
                          </span>
                        ) : section.status === 'error' ? (
                          <span className="text-[12px] text-red-700">
                            Không tải được
                          </span>
                        ) : (
                          <span className="text-[12px] text-slate-400">...</span>
                        )}
                      </Link>
                    );
                  })}
                </div>
              </section>
            )}

          </div>
        )}
          </div>
        </div>
      )}
    </div>
  );
}
