'use client';
import { useEffect, useRef, useState } from 'react';
import { Landmark } from 'lucide-react';
import {
  HRM_PAY_ITEM_CATEGORY_LABELS,
  HRM_PAY_POLICY_SCOPE_LABELS,
  type HrmPayPolicyPreview,
  type HrmPayPolicyPreviewLine,
} from '@enterprise-platform/contracts-hrm';
import { HrmApiError } from '../../hrm-api';
import { payPolicyApi } from '../../hrm-pay-policy-api';
import { currentMonth, viDate } from '../../pay-policy-form';
import { MonthStepper } from '../month-stepper';
import { SortableTable, type SortableColumn } from '../my-leave/sortable-table';
import { InfoNote } from '../settings-kit';

type Row = HrmPayPolicyPreviewLine & { key: string };

const columns: SortableColumn<Row>[] = [
  {
    key: 'item',
    label: 'Khoản',
    width: 190,
    sortValue: (r) => r.payItemName,
    render: (r) => (
      <span>
        <span className="font-semibold text-slate-900">{r.payItemName}</span>
        <span className="block text-[11px] text-slate-500">{HRM_PAY_ITEM_CATEGORY_LABELS[r.category]}</span>
      </span>
    ),
  },
  { key: 'method', label: 'Cách tính', width: 170, sortValue: (r) => r.methodLabel, render: (r) => r.methodLabel },
  { key: 'explanation', label: 'Số liệu', width: 300, sortValue: (r) => r.explanation, render: (r) => r.explanation },
  {
    key: 'source',
    label: 'Lấy từ',
    width: 220,
    sortValue: (r) => r.source.scopeType,
    render: (r) => (
      <span>
        <span className="font-semibold text-slate-800">
          {r.source.scopeType === 'COMPANY'
            ? HRM_PAY_POLICY_SCOPE_LABELS.COMPANY
            : `${HRM_PAY_POLICY_SCOPE_LABELS[r.source.scopeType]}: ${r.source.scopeLabel}`}
        </span>
        <span className="block text-[11px] text-slate-500">
          {r.source.policyName} · phiên bản {r.source.versionNo}
        </span>
      </span>
    ),
  },
];

/** Bảng khoản của từng đoạn ngày trong tháng, kèm cách tính, số liệu và nguồn ưu tiên. */
export function PayPolicyPreviewView({ preview }: { preview: HrmPayPolicyPreview }) {
  const multi = preview.segments.length > 1;
  return (
    <div className="space-y-3" data-testid="pay-policy-preview">
      {preview.warnings.map((warning) => (
        <InfoNote key={warning} tone="amber">
          {warning}
        </InfoNote>
      ))}
      {preview.segments.map((segment) => (
        <div key={segment.from} className="space-y-1.5">
          {multi || segment.unitName || segment.positionName ? (
            <p className="text-[13px] font-semibold text-slate-700">
              {multi ? `${viDate(segment.from)} → ${viDate(segment.to)}` : null}
              {segment.positionName || segment.unitName ? (
                <span className="font-normal text-slate-500">
                  {multi ? ' · ' : ''}
                  {[segment.positionName, segment.unitName].filter(Boolean).join(', ')}
                </span>
              ) : null}
            </p>
          ) : null}
          {segment.lines.length ? (
            <SortableTable
              label={`Khoản áp dụng ${viDate(segment.from)} đến ${viDate(segment.to)}`}
              columns={columns}
              rows={segment.lines.map((l) => ({ ...l, key: l.payItemId }))}
              rowKey={(r) => r.key}
              empty="Không có khoản nào."
            />
          ) : null}
          {segment.excluded.length ? (
            <p className="text-[12px] text-slate-500">
              Không áp dụng:{' '}
              {segment.excluded
                .map(
                  (l) =>
                    `${l.payItemName} (bỏ ở ${HRM_PAY_POLICY_SCOPE_LABELS[l.source.scopeType].toLowerCase()} ${l.source.scopeLabel})`,
                )
                .join('; ')}
            </p>
          ) : null}
        </div>
      ))}
    </div>
  );
}

/** Tải xem thử cho một nhân viên và một tháng; `onForbidden` khi người xem không có quyền (403). */
export function usePayPolicyPreview(employeeId: string, month: string, onForbidden?: () => void) {
  const [preview, setPreview] = useState<HrmPayPolicyPreview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const forbiddenRef = useRef(onForbidden);
  forbiddenRef.current = onForbidden;
  useEffect(() => {
    if (!employeeId || !month) {
      setPreview(null);
      return;
    }
    let alive = true;
    setLoading(true);
    setError('');
    payPolicyApi
      .preview(employeeId, month)
      .then((data) => alive && setPreview(data))
      .catch((e) => {
        if (!alive) return;
        if (e instanceof HrmApiError && e.status === 403) forbiddenRef.current?.();
        setPreview(null);
        setError(e instanceof Error ? e.message : 'Không tải được chính sách áp dụng');
      })
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [employeeId, month]);
  return { preview, loading, error };
}

/**
 * Mục "Chính sách lương đang áp dụng" trong hồ sơ lương của một nhân viên: các khoản của tháng chọn (mặc định tháng này),
 * cách tính, số liệu và nguồn. Người không có quyền xem (403) thì ẩn cả mục.
 */
export function EmployeePayPolicySection({ employeeId }: { employeeId: string }) {
  const [month, setMonth] = useState(currentMonth());
  const [hidden, setHidden] = useState(false);
  const { preview, loading, error } = usePayPolicyPreview(employeeId, month, () => setHidden(true));
  if (hidden) return null;
  return (
    <section aria-label="Chính sách lương đang áp dụng" data-testid="employee-pay-policy" className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="flex items-center gap-1.5 text-[15px] font-bold text-slate-900">
            <Landmark aria-hidden="true" className="size-4 text-blue-600" />
            Chính sách lương đang áp dụng
          </h3>
          <p className="text-[12px] text-slate-500">Các khoản sẽ tính cho tháng đã chọn và nơi lấy từng khoản.</p>
        </div>
        <MonthStepper month={month} onChange={setMonth} />
      </div>
      {loading ? <p className="text-[13px] text-slate-500">Đang tải...</p> : null}
      {error && !loading ? (
        <InfoNote tone="red" role="alert">
          {error}
        </InfoNote>
      ) : null}
      {preview && !loading ? <PayPolicyPreviewView preview={preview} /> : null}
    </section>
  );
}
