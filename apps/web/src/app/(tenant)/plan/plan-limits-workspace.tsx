'use client';

import type { TenantOwnLimitsView } from '@enterprise-platform/contracts-tenancy';
import { SupportContactPanel } from '@enterprise-platform/shared-ui';
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { loadOwnLimits } from './plan-limits-client';
import {
  sortRows,
  toResourceRows,
  trialText,
  visibleFeatures,
  type LimitTone,
  type PlanResourceRow,
  type PlanSortKey,
  type SortDirection,
} from './plan-limits-model';

const BAR_COLOR: Record<LimitTone, string> = {
  ok: 'bg-emerald-500',
  warning: 'bg-amber-500',
  exceeded: 'bg-red-600',
  unlimited: 'bg-slate-300',
};

const TONE_LABEL: Record<LimitTone, string> = {
  ok: 'Bình thường',
  warning: 'Sắp hết',
  exceeded: 'Đã hết',
  unlimited: 'Không giới hạn',
};

const TONE_BADGE: Record<LimitTone, string> = {
  ok: 'bg-emerald-50 text-emerald-700',
  warning: 'bg-amber-50 text-amber-800',
  exceeded: 'bg-red-50 text-red-700',
  unlimited: 'bg-slate-100 text-slate-600',
};

const TH = 'relative px-4 py-2 text-left text-[12px] font-semibold tracking-[0.4px] text-slate-500 uppercase select-none';
const MIN_COLUMN = 90;

interface ColumnDef {
  readonly id: string;
  readonly label: string;
  readonly sort?: PlanSortKey;
}

const COLUMNS: readonly ColumnDef[] = [
  { id: 'label', label: 'Tài nguyên', sort: 'label' },
  { id: 'used', label: 'Đã dùng / hạn mức', sort: 'used' },
  { id: 'percent', label: 'Mức dùng', sort: 'percent' },
];

export function PlanLimitsWorkspace() {
  const [view, setView] = useState<TenantOwnLimitsView | null | undefined>(undefined);

  const load = useCallback((force: boolean) => {
    setView(undefined);
    void loadOwnLimits({ force }).then(setView);
  }, []);

  useEffect(() => {
    load(false);
  }, [load]);

  if (view === undefined) {
    return <p className="rounded-lg border border-[#e5e7eb] bg-white p-4 text-sm text-slate-500">Đang tải gói và hạn mức...</p>;
  }
  if (view === null) {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-3 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800">
        <span>Không tải được thông tin gói và hạn mức. Bạn cần quyền quản trị công ty để xem mục này.</span>
        <button type="button" onClick={() => load(true)} className="rounded-md border border-red-300 bg-white px-3 py-1 font-semibold hover:bg-red-100">
          Thử lại
        </button>
      </div>
    );
  }
  return <PlanLimitsView view={view} />;
}

export function PlanLimitsView({ view }: { view: TenantOwnLimitsView }) {
  const rows = useMemo(() => toResourceRows(view), [view]);
  const features = useMemo(() => visibleFeatures(view), [view]);
  const expired = view.subscriptionState === 'trial_expired';
  const showTrial = view.subscriptionState === 'trial' || expired;
  const trial = !showTrial ? null : expired ? 'Đã hết hạn dùng thử' : trialText(view.trialEndsAt, new Date(), view.daysLeft);
  const trialDays = view.daysLeft ?? null;

  return (
    <div className="space-y-4">
      <section className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-lg border border-[#e5e7eb] bg-white p-4 shadow-[0_1px_3px_rgba(0,0,0,0.04)]">
        <div>
          <div className="text-[12px] font-semibold tracking-[0.4px] text-slate-500 uppercase">Gói hiện tại</div>
          <div className="text-lg font-bold text-slate-900" data-testid="plan-name">
            {view.planName ?? 'Chưa gán gói'}
          </div>
        </div>
        {trial ? (
          <span
            data-testid="plan-trial"
            className={`rounded-full px-3 py-1 text-[13px] font-semibold ${expired ? 'bg-red-50 text-red-700' : trialDays !== null && trialDays <= 7 ? 'bg-amber-50 text-amber-800' : 'bg-blue-50 text-blue-700'}`}
          >
            {trial}
          </span>
        ) : null}
      </section>

      <section className="overflow-hidden rounded-lg border border-[#e5e7eb] bg-white shadow-[0_1px_3px_rgba(0,0,0,0.04)]">
        <h2 className="border-b border-[#eef0f3] px-4 py-2.5 text-[14px] font-bold text-slate-900">Hạn mức tài nguyên</h2>
        {rows.length === 0 ? (
          <p className="p-4 text-sm text-slate-500">Gói của công ty chưa đặt hạn mức nào.</p>
        ) : (
          <ResourceTable rows={rows} />
        )}
      </section>

      {features.length > 0 ? (
        <section className="overflow-hidden rounded-lg border border-[#e5e7eb] bg-white shadow-[0_1px_3px_rgba(0,0,0,0.04)]">
          <h2 className="border-b border-[#eef0f3] px-4 py-2.5 text-[14px] font-bold text-slate-900">Tính năng</h2>
          <ul className="grid gap-px bg-[#eef0f3] sm:grid-cols-2 lg:grid-cols-3">
            {features.map((feature) => (
              <li key={feature.featureKey} className="flex items-center justify-between gap-3 bg-white px-4 py-2.5 text-[14px]">
                <span className="text-slate-800">{feature.label}</span>
                <span
                  data-testid={`feature-${feature.featureKey}`}
                  className={`shrink-0 rounded-full px-2.5 py-0.5 text-[12px] font-semibold ${feature.enabled ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500'}`}
                >
                  {feature.enabled ? 'Đang bật' : 'Chưa bật'}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <section className="overflow-hidden rounded-lg border border-[#e5e7eb] bg-white shadow-[0_1px_3px_rgba(0,0,0,0.04)]" data-testid="plan-contact">
        <h2 className="border-b border-[#eef0f3] px-4 py-2.5 text-[14px] font-bold text-slate-900">Liên hệ nâng gói</h2>
        <div className="flex max-w-xl flex-col gap-3 p-4 text-[14px]">
          <p className="text-slate-600">Cần thêm hạn mức, tính năng hoặc gia hạn gói? Liên hệ quản trị hệ thống theo thông tin dưới đây.</p>
          <SupportContactPanel contact={view.contact} />
        </div>
      </section>
    </div>
  );
}

function ResourceTable({ rows }: { rows: readonly PlanResourceRow[] }) {
  const [sort, setSort] = useState<{ key: PlanSortKey; direction: SortDirection }>({ key: 'percent', direction: 'desc' });
  const [widths, setWidths] = useState<readonly number[] | null>(null);
  const headRefs = useRef<(HTMLTableCellElement | null)[]>([]);
  const sorted = useMemo(() => sortRows(rows, sort.key, sort.direction), [rows, sort]);

  function toggle(key: PlanSortKey) {
    setSort((current) => (current.key === key ? { key, direction: current.direction === 'asc' ? 'desc' : 'asc' } : { key, direction: key === 'label' ? 'asc' : 'desc' }));
  }

  // Kéo mép phải tiêu đề để đổi độ rộng cột; lần kéo đầu chốt độ rộng hiện tại của mọi cột.
  function startResize(index: number, event: ReactPointerEvent) {
    event.preventDefault();
    event.stopPropagation();
    const base = widths ?? headRefs.current.map((cell) => cell?.getBoundingClientRect().width ?? 160);
    const startX = event.clientX;
    const startWidth = base[index] ?? 160;
    const onMove = (move: PointerEvent) => {
      const next = [...base];
      next[index] = Math.max(MIN_COLUMN, startWidth + move.clientX - startX);
      setWidths(next);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }

  return (
    <div className="overflow-x-auto">
      <table className={`w-full min-w-[640px] border-collapse text-[14px] ${widths ? 'table-fixed' : ''}`}>
        {widths ? (
          <colgroup>
            {widths.map((width, index) => (
              <col key={COLUMNS[index].id} style={{ width }} />
            ))}
          </colgroup>
        ) : null}
        <thead>
          <tr className="border-b border-[#eef0f3] bg-[#fafbfc]">
            {COLUMNS.map((column, index) => {
              const active = sort.key === column.sort;
              return (
                <th
                  key={column.id}
                  ref={(cell) => {
                    headRefs.current[index] = cell;
                  }}
                  scope="col"
                  aria-sort={active ? (sort.direction === 'asc' ? 'ascending' : 'descending') : 'none'}
                  className={TH}
                >
                  <button
                    type="button"
                    onClick={() => column.sort && toggle(column.sort)}
                    className="inline-flex items-center gap-1 text-left font-semibold uppercase hover:text-slate-800"
                  >
                    {column.label}
                    <span aria-hidden className="text-[10px]">
                      {active ? (sort.direction === 'asc' ? '▲' : '▼') : ''}
                    </span>
                  </button>
                  {index < COLUMNS.length - 1 ? (
                    <span
                      role="separator"
                      aria-orientation="vertical"
                      aria-label={`Đổi độ rộng cột ${column.label}`}
                      onPointerDown={(event) => startResize(index, event)}
                      className="absolute top-0 right-0 h-full w-2 cursor-col-resize hover:bg-slate-200"
                    />
                  ) : null}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {sorted.map((row) => (
            <tr key={row.key} data-testid={`limit-row-${row.key}`} className="border-b border-[#f1f3f6] last:border-b-0 align-top">
              <td className="px-4 py-2.5 break-words whitespace-normal">
                <span className="font-medium text-slate-900">{row.label}</span>
                {row.monthly ? (
                  <span className="ml-2 rounded bg-slate-100 px-1.5 py-0.5 align-middle text-[11px] font-semibold text-slate-600">Theo tháng</span>
                ) : null}
              </td>
              <td className="px-4 py-2.5 break-words whitespace-normal tabular-nums text-slate-800">
                {row.tone === 'unlimited' ? (
                  <>
                    {row.usedText} {row.unit} <span className="text-slate-500">/ {row.limitText}</span>
                  </>
                ) : (
                  <>
                    {row.usedText} / {row.limitText} {row.mode === 'blocked' ? '' : row.unit}
                  </>
                )}
              </td>
              <td className="px-4 py-2.5">
                {row.percent === null ? (
                  <span className={`rounded-full px-2.5 py-0.5 text-[12px] font-semibold ${TONE_BADGE.unlimited}`}>Không giới hạn</span>
                ) : (
                  <div className="flex items-center gap-2">
                    <div
                      role="progressbar"
                      aria-label={`Mức dùng ${row.label}`}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={row.percent}
                      data-tone={row.tone}
                      className="h-2 min-w-[80px] flex-1 overflow-hidden rounded-full bg-slate-100"
                    >
                      <div className={`h-full rounded-full ${BAR_COLOR[row.tone]}`} style={{ width: `${row.percent}%` }} />
                    </div>
                    <span className="w-10 shrink-0 text-right text-[12px] font-semibold tabular-nums text-slate-700">{row.percent}%</span>
                    <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold ${TONE_BADGE[row.tone]}`}>{TONE_LABEL[row.tone]}</span>
                  </div>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
