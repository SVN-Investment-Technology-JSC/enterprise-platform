'use client';
import { useEffect, useState } from 'react';
import type { HrmRequestTimePreview } from '@enterprise-platform/contracts-hrm';
import { hrmFetch } from '../hrm-api';
import { formatHours } from '../request-time-format';
import { DateTimeInput, splitDateTime } from './date-time-input';

const formatDays = (days: number) => String(Math.round(days * 100) / 100).replace('.', ',');

/**
 * Tính trước thời gian của một khoảng bằng máy chủ (`GET /requests/time-preview`), chờ 300ms sau lần chọn cuối.
 * Dùng chung cho ô chọn "từ ngày giờ đến ngày giờ" và ô chọn "ngày + giờ" của làm thêm giờ.
 */
export function useRequestTimePreview({
  employeeId,
  fromAt,
  toAt,
  leaveTypeId,
  kind,
  showPreview = true,
  onPreview,
}: {
  employeeId: string;
  fromAt: string;
  toAt: string;
  leaveTypeId?: string;
  kind: 'leave' | 'ot' | 'trip' | 'remote';
  showPreview?: boolean;
  /** Báo kết quả tính cho form cha; null khi chưa đủ dữ liệu hoặc đang tính. */
  onPreview?: (preview: HrmRequestTimePreview | null) => void;
}) {
  const [preview, setPreview] = useState<HrmRequestTimePreview | null>(null);
  const [previewError, setPreviewError] = useState('');
  const ordered = !fromAt || !toAt || toAt > fromAt;

  useEffect(() => {
    onPreview?.(null);
    setPreview(null);
    setPreviewError('');
    if (!showPreview || !employeeId || !fromAt || !toAt || !ordered) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      const query = new URLSearchParams({ employeeId, fromAt, toAt });
      if (leaveTypeId) query.set('leaveTypeId', leaveTypeId);
      if (kind !== 'leave') query.set('kind', kind);
      hrmFetch<{ data: HrmRequestTimePreview }>(`/requests/time-preview?${query}`)
        .then((result) => {
          if (cancelled) return;
          // Phản hồi không đúng hình dạng (máy chủ cũ) thì không hiển thị và không chặn gửi đơn.
          if (typeof result?.data?.totalMinutes !== 'number') return;
          setPreview(result.data);
          onPreview?.(result.data);
        })
        .catch((e) => {
          if (cancelled) return;
          setPreviewError(e instanceof Error ? e.message : 'Không tính được thời gian');
        });
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // onPreview là callback của form cha, không đưa vào phụ thuộc để tránh tính lại mỗi lần render.
  }, [employeeId, fromAt, toAt, leaveTypeId, kind, showPreview, ordered]);
  return { preview, previewError, ordered };
}

/**
 * Chọn khoảng thời gian của đơn: từ ngày giờ đến ngày giờ. Số giờ và số ngày công do máy chủ tính theo ca thực tế
 * của nhân viên (`GET /requests/time-preview`), nên con số hiển thị trước khi gửi chính là con số sẽ được lưu.
 */
export function RequestTimeRange({
  employeeId,
  fromAt,
  toAt,
  onChange,
  onPreview,
  leaveTypeId,
  kind = 'leave',
  /** false: chỉ ghi nhận khoảng thời gian, không xin tính theo ca (loại đơn tuỳ chỉnh). */
  showPreview = true,
  fromLabel = 'Từ ngày giờ',
  toLabel = 'Đến ngày giờ',
  disabled,
  dateOnly = false,
  showSummary = true,
  compact = false,
  trailing,
  reserveTrailing = false,
}: {
  /** true: dòng gọn cho khoảng bổ sung (không nhãn trên ô; nhãn còn ở aria-label). */
  compact?: boolean;
  /** Phần cuối dòng (ví dụ nút xoá khoảng); chiếm cột cố định để các dòng thẳng hàng. */
  trailing?: React.ReactNode;
  /** Giữ sẵn cột cuối (rỗng) cho dòng chính để thẳng hàng với các dòng có nút xoá. */
  reserveTrailing?: boolean;
  /** Chỉ chọn ngày bắt đầu và kết thúc; giờ giữ theo giá trị truyền vào. */
  dateOnly?: boolean;
  /** false: không hiện thẻ tổng giờ/ngày công và cảnh báo; chỉ còn lỗi chặn gửi đơn (nơi khác đã có thẻ tính riêng). */
  showSummary?: boolean;
  employeeId: string;
  fromAt: string;
  toAt: string;
  onChange: (next: { fromAt: string; toAt: string }) => void;
  /** Báo kết quả tính cho form cha để chặn gửi khi có lỗi; null khi chưa đủ dữ liệu hoặc đang tính. */
  onPreview?: (preview: HrmRequestTimePreview | null) => void;
  leaveTypeId?: string;
  /**
   * Loại đơn quyết định cách máy chủ tính: `leave` theo ca (bỏ ngày nghỉ), `ot` chỉ tính khoảng đã chọn và bắt lỗi khi trùng
   * giờ ca, `trip` tính số ngày công tác theo ca (mỗi ngày cả ca hoặc nửa ca, ngày nghỉ và ngày lễ không tính) và báo lỗi khi sai khung ca,
   * `remote` tính số ngày làm việc từ xa theo ca (cả ca = 1, nửa ca = 0,5; ngày nghỉ, lễ không tính) và không chặn gửi đơn.
   */
  kind?: 'leave' | 'ot' | 'trip' | 'remote';
  showPreview?: boolean;
  fromLabel?: string;
  toLabel?: string;
  disabled?: boolean;
}) {
  const { preview, previewError, ordered } = useRequestTimePreview({
    employeeId,
    fromAt,
    toAt,
    leaveTypeId,
    kind,
    showPreview,
    onPreview,
  });

  return (
    <div className="space-y-2" data-testid="request-time-range">
      <div
        className={`grid grid-cols-1 items-end gap-3 ${trailing || reserveTrailing ? 'md:grid-cols-[1fr_auto_1fr_4.5rem]' : 'md:grid-cols-[1fr_auto_1fr]'}`}
      >
        <label className="block space-y-1.5">
          {!compact && (
            <span className="text-xs font-semibold text-slate-700">
              {fromLabel} <span className="text-rose-500">*</span>
            </span>
          )}
          <DateTimeInput
            value={fromAt}
            disabled={disabled}
            dateOnly={dateOnly}
            aria-label={fromLabel}
            onChange={(value) => {
              // Chọn ngày bắt đầu sau ngày kết thúc hiện tại thì kéo ngày kết thúc theo, giữ giờ kết thúc.
              const from = splitDateTime(value);
              const to = splitDateTime(toAt);
              const nextTo =
                from.date && to.date && to.date < from.date
                  ? `${from.date}T${to.time || from.time}`
                  : toAt;
              onChange({ fromAt: value, toAt: nextTo });
            }}
          />
        </label>
        <span aria-hidden="true" className="hidden pb-2 text-slate-400 md:block">
          →
        </span>
        <label className="block space-y-1.5">
          {!compact && (
            <span className="text-xs font-semibold text-slate-700">
              {toLabel} <span className="text-rose-500">*</span>
            </span>
          )}
          <DateTimeInput
            value={toAt}
            disabled={disabled}
            dateOnly={dateOnly}
            aria-label={toLabel}
            onChange={(value) => onChange({ fromAt, toAt: value })}
          />
        </label>
        {(trailing || reserveTrailing) && <div className="flex h-9 items-center">{trailing}</div>}
      </div>
      {kind === 'trip' && !dateOnly && !preview && !previewError && (
        <p className="text-[11px] text-slate-500">
          Ngày nghỉ và ngày lễ không tính công tác.
        </p>
      )}
      {!ordered && (
        <p role="alert" className="text-xs font-semibold text-rose-600">
          Thời điểm kết thúc phải sau thời điểm bắt đầu.
        </p>
      )}
      {previewError && (
        <p role="alert" className="text-xs font-semibold text-rose-600">
          {previewError}
        </p>
      )}
      {/* Công tác (hoặc showSummary=false): không hiện thẻ tính toán; chỉ giữ lỗi chặn gửi đơn để người dùng biết cần sửa gì. */}
      {(kind === 'trip' || !showSummary) &&
        preview?.errors.map((text) => (
          <p key={text} role="alert" className="text-xs font-semibold text-rose-600">
            {text}
          </p>
        ))}
      {preview && kind !== 'trip' && showSummary && (
        <div
          role="status"
          className="space-y-1 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700"
        >
          <p className="font-semibold text-slate-900" data-testid="time-total">
            {kind === 'remote' ? (
              <>
                Số ngày làm việc từ xa: {formatDays(preview.totalDays)} ngày
                {preview.totalMinutes > 0 ? ` (${formatHours(preview.totalMinutes)} giờ)` : ''}
              </>
            ) : (
              <>
                {kind !== 'leave' ? 'Tổng thời gian: ' : ''}
                {formatHours(preview.totalMinutes)} giờ
                {preview.totalDays > 0 ? ` (${formatDays(preview.totalDays)} ngày công)` : ''}
              </>
            )}
          </p>
          {preview.errors.map((text) => (
            <p key={text} className="font-semibold text-rose-600">
              {text}
            </p>
          ))}
          {preview.warnings.map((text) => (
            <p key={text} className="text-amber-700">
              {text}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}
