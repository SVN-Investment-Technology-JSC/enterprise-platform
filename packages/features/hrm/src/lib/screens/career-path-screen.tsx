'use client';
import { useEffect, useMemo, useState } from 'react';
import type { HrmCareerEvent } from '@enterprise-platform/contracts-hrm';
import { Loader2, Milestone } from 'lucide-react';
import { hrmFetch } from '../hrm-api';
import { CareerTimeline } from '../ui/career-timeline';
import { HubTabsSlot } from '../ui/hrm-tab-hub';
import { careerPathSteps } from '../career-path-model';
import { myCareerEventsPath } from '../hrm-career-api';

/**
 * Lộ trình thăng tiến của chính mình: chuỗi chức danh theo thời gian (bổ nhiệm, thăng chức, điều chuyển) và dòng thời gian đầy đủ
 * gồm quyết định nhân sự đã ghi nhận hoặc đã áp dụng, quyết định chờ hiệu lực, hợp đồng và (khi có `hrm.self.salary`) mốc lương.
 * Chỉ xem; dữ liệu là `GET /my-profile/career-events` (quyền `hrm.self.read`), nên nhân viên nào cũng xem được lộ trình của riêng
 * mình mà không cần quyền nhân sự.
 */
export default function CareerPathScreen() {
  const [events, setEvents] = useState<HrmCareerEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    hrmFetch<{ data: HrmCareerEvent[] }>(myCareerEventsPath())
      .then((payload) => alive && setEvents(payload?.data ?? []))
      .catch(() => alive && setError('Không tải được lộ trình thăng tiến. Vui lòng thử lại.'))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, []);

  const steps = useMemo(() => careerPathSteps(events), [events]);

  return (
    <div className="space-y-4">
      <HubTabsSlot />
      {loading ? (
        <p className="flex items-center gap-2 text-sm text-slate-500">
          <Loader2 className="size-4 animate-spin" aria-hidden /> Đang tải…
        </p>
      ) : error ? (
        <p role="alert" className="text-sm text-rose-600">
          {error}
        </p>
      ) : events.length === 0 ? (
        <p className="rounded-xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-500">
          Chưa có quyết định bổ nhiệm, thăng chức hay hợp đồng nào được ghi nhận.
        </p>
      ) : (
        <>
          {steps.length > 0 ? (
            <section aria-label="Chặng đường chức danh" className="rounded-xl border border-slate-200 bg-white p-5">
              <h2 className="mb-3 flex items-center gap-2 text-sm font-bold text-slate-900">
                <Milestone className="size-4 text-amber-600" aria-hidden /> Chặng đường chức danh
              </h2>
              <ol className="flex flex-wrap items-center gap-2">
                {steps.map((step, index) => (
                  <li key={`${step.positionName}-${step.date}`} className="flex items-center gap-2">
                    {index > 0 ? (
                      <span aria-hidden className="text-slate-300">
                        →
                      </span>
                    ) : null}
                    <span
                      className={`rounded-lg border px-3 py-1.5 text-[13px] font-semibold ${
                        index === steps.length - 1
                          ? 'border-amber-300 bg-amber-50 text-amber-900'
                          : 'border-slate-200 bg-slate-50 text-slate-700'
                      }`}
                    >
                      {step.positionName}
                      <small className="ml-2 font-normal text-slate-500">{step.label}</small>
                    </span>
                  </li>
                ))}
              </ol>
            </section>
          ) : null}
          <section aria-label="Dòng thời gian" className="rounded-xl border border-slate-200 bg-white p-5">
            <CareerTimeline events={events} />
          </section>
        </>
      )}
    </div>
  );
}
