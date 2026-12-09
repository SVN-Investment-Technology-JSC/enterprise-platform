'use client';
import { useEffect, useState } from 'react';
import { CalendarClock, Wallet } from 'lucide-react';
import type { HrmMySalary, HrmSalaryEntry } from '@enterprise-platform/contracts-hrm';
import { salaryApi } from '../hrm-salary-api';
import { SALARY_TYPE_LABELS, formatMoneyVnd } from '../hrm-salary-format';
import { formatDateVn } from '../personnel-decision-rules';
import { PageTitle } from '../ui/page-title';
import { InfoNote } from '../ui/settings-kit';
import { SortableTable, type SortableColumn } from '../ui/my-leave/sortable-table';

const gradeText = (e: HrmSalaryEntry) =>
  e.gradeName ? `${e.gradeName}${e.stepNo ? ` · bậc ${e.stepNo}` : ''}` : '----';

const columns: SortableColumn<HrmSalaryEntry>[] = [
  {
    key: 'from',
    label: 'Áp dụng từ',
    width: 110,
    sortValue: (e) => e.effectiveFrom,
    render: (e) => <span className="font-semibold text-slate-900">{formatDateVn(e.effectiveFrom)}</span>,
  },
  {
    key: 'to',
    label: 'Đến ngày',
    width: 110,
    sortValue: (e) => e.effectiveTo ?? '9999-12-31',
    render: (e) => (e.effectiveTo ? formatDateVn(e.effectiveTo) : 'Đến nay'),
  },
  {
    key: 'amount',
    label: 'Mức lương',
    width: 150,
    align: 'right',
    sortValue: (e) => e.baseSalary,
    render: (e) => <span className="font-mono font-bold text-blue-700">{formatMoneyVnd(e.baseSalary)}</span>,
  },
  {
    key: 'type',
    label: 'Loại',
    width: 130,
    sortValue: (e) => SALARY_TYPE_LABELS[e.salaryType] ?? e.salaryType,
    render: (e) => SALARY_TYPE_LABELS[e.salaryType] ?? e.salaryType,
  },
  {
    key: 'grade',
    label: 'Ngạch, bậc',
    width: 150,
    sortValue: (e) => gradeText(e),
    render: (e) => gradeText(e),
  },
  {
    key: 'reason',
    label: 'Căn cứ',
    width: 220,
    sortValue: (e) => e.changeReason ?? '',
    render: (e) => <span className="text-slate-600">{e.changeReason || '----'}</span>,
  },
];

/** Hồ sơ và lương → Mức lương: mức đang áp dụng hôm nay, thay đổi sắp tới và lịch sử lương của chính mình. */
export default function MySalaryScreen() {
  const [data, setData] = useState<HrmMySalary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    salaryApi
      .mine()
      .then((result) => alive && setData(result.data))
      .catch((e) => alive && setError(e instanceof Error ? e.message : 'Không tải được mức lương'))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, []);

  const current = data?.current ?? null;
  const upcoming = data?.upcoming ?? null;

  return (
    <div className="mx-auto flex max-w-[1200px] flex-col gap-3 @container">
      <PageTitle withTabs title="Mức lương của tôi" description="Mức lương theo thời gian do bộ phận nhân sự, tiền lương cập nhật." />

      {error ? (
        <InfoNote tone="red" role="alert">
          {error}
        </InfoNote>
      ) : null}

      <div className="grid grid-cols-1 gap-3 @2xl:grid-cols-2">
        <section className="rounded-xl border border-blue-100 bg-blue-50/50 p-4" aria-label="Mức lương đang áp dụng">
          <p className="flex items-center gap-1.5 text-[13px] font-semibold text-slate-600">
            <Wallet aria-hidden="true" className="size-4 text-blue-600" />
            Mức lương đang áp dụng
          </p>
          {current ? (
            <>
              <p className="mt-1 font-mono text-2xl font-bold text-blue-700">{formatMoneyVnd(current.baseSalary)}</p>
              <p className="mt-0.5 text-[13px] text-slate-600">
                {SALARY_TYPE_LABELS[current.salaryType] ?? current.salaryType} · áp dụng từ {formatDateVn(current.effectiveFrom)}
                {current.gradeName ? ` · ${gradeText(current)}` : ''}
              </p>
            </>
          ) : (
            <p className="mt-2 text-sm text-slate-500">
              {loading ? 'Đang tải...' : 'Chưa có mức lương áp dụng. Liên hệ bộ phận nhân sự nếu cần.'}
            </p>
          )}
        </section>
        <section
          className={`rounded-xl border p-4 ${upcoming ? 'border-amber-200 bg-amber-50/60' : 'border-slate-200 bg-white'}`}
          aria-label="Thay đổi sắp tới"
        >
          <p className="flex items-center gap-1.5 text-[13px] font-semibold text-slate-600">
            <CalendarClock aria-hidden="true" className="size-4 text-amber-600" />
            Thay đổi sắp tới
          </p>
          {upcoming ? (
            <>
              <p className="mt-1 font-mono text-2xl font-bold text-amber-800">{formatMoneyVnd(upcoming.baseSalary)}</p>
              <p className="mt-0.5 text-[13px] text-slate-600">Áp dụng từ {formatDateVn(upcoming.effectiveFrom)}</p>
            </>
          ) : (
            <p className="mt-2 text-sm text-slate-500">{loading ? 'Đang tải...' : 'Chưa có thay đổi nào sắp áp dụng.'}</p>
          )}
        </section>
      </div>

      <section className="space-y-2">
        <h2 className="text-sm font-bold text-slate-800">Lịch sử lương</h2>
        <SortableTable
          label="Lịch sử lương của tôi"
          columns={columns}
          rows={data?.history ?? []}
          rowKey={(e) => `${e.effectiveFrom}-${e.baseSalary}`}
          loading={loading}
          empty="Chưa có lịch sử lương."
        />
      </section>
    </div>
  );
}
