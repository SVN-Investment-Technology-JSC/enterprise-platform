'use client';

import { useEffect, useRef, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import type { HrmTimesheetBoard } from '@enterprise-platform/contracts-hrm';
import {
  nextAbsenceWindow,
  type AbsenceExtraRange,
  type AbsenceShiftHours,
  type AbsenceWindowInput,
} from '../absence-model';
import { hrmFetch } from '../hrm-api';
import { MAX_REQUEST_RANGES, rangeLabel } from '../request-ranges';
import { AbsenceTimeFields } from './absence-time-fields';
import { Button } from './button';

/** Ca của ngày vắng (từ bảng công của chính người đăng nhập); `enabled` false (tạo hộ) thì không tải, máy chủ kiểm ca khi gửi. */
function useAbsenceShift(date: string, enabled: boolean): AbsenceShiftHours | null {
  const [shift, setShift] = useState<AbsenceShiftHours | null>(null);
  useEffect(() => {
    if (!enabled || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      setShift(null);
      return;
    }
    let live = true;
    hrmFetch<{ data: HrmTimesheetBoard }>(`/timesheet-board?${new URLSearchParams({ month: date.slice(0, 7), self: '1' })}`)
      .then((res) => {
        if (!live) return;
        const day = res.data.employees[0]?.days[date];
        setShift(
          day?.shiftStart && day?.shiftEnd
            ? { start: day.shiftStart, end: day.shiftEnd, breakStart: day.shiftBreakStart ?? null, breakEnd: day.shiftBreakEnd ?? null }
            : null,
        );
      })
      .catch(() => live && setShift(null));
    return () => {
      live = false;
    };
  }, [date, enabled]);
  return shift;
}

function ExtraRow({
  index,
  range,
  loadShift,
  disabled,
  onChange,
  onRemove,
}: {
  index: number;
  range: AbsenceExtraRange;
  loadShift: boolean;
  disabled?: boolean;
  onChange: (next: Partial<AbsenceExtraRange>) => void;
  onRemove: () => void;
}) {
  const shift = useAbsenceShift(range.date, loadShift);
  // Ca của ngày đã chọn báo ngược lên danh sách để kiểm tra khi gửi đơn (chỉ báo lại khi ca đổi).
  const report = useRef(onChange);
  report.current = onChange;
  useEffect(() => {
    report.current({ shift });
  }, [shift]);
  return (
    <div data-testid={`absence-extra-${index + 2}`} className="space-y-2 rounded-lg border border-slate-200 bg-slate-50/60 p-3">
      <div className="flex items-center justify-between">
        <span className="text-xs font-bold text-slate-800">{rangeLabel(index + 1, 'absence')}</span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={`Xoá ${rangeLabel(index + 1, 'absence').toLowerCase()}`}
          className="h-7 gap-1 px-2 text-xs text-rose-600 hover:bg-rose-50 hover:text-rose-700"
          disabled={disabled}
          onClick={onRemove}
        >
          <Trash2 className="size-3.5" />
          Xoá
        </Button>
      </div>
      <AbsenceTimeFields
        date={range.date}
        from={range.from}
        to={range.to}
        shift={shift}
        disabled={disabled}
        onChange={(next) => onChange(next)}
      />
    </div>
  );
}

/**
 * Các khoảng vắng bổ sung của một đơn vắng mặt: mỗi khoảng là một ngày cùng từ giờ, đến giờ và được kiểm tra theo ca của ngày đó.
 * Khoảng chính nằm ở form chính; tất cả được gửi thành MỘT đơn nhiều khoảng, duyệt hoặc từ chối cùng lúc.
 */
export function AbsenceExtraRanges({
  main,
  ranges,
  onChange,
  disabled,
  loadShift,
}: {
  /** Khoảng chính (để gợi ý khoảng kế tiếp). */
  main: AbsenceWindowInput;
  ranges: readonly AbsenceExtraRange[];
  onChange: (ranges: AbsenceExtraRange[]) => void;
  disabled?: boolean;
  /** false khi tạo hộ: bảng công tải về không phải của nhân viên được làm hộ. */
  loadShift: boolean;
}) {
  const total = ranges.length + 1;
  // Nhiều dòng có thể báo ca cùng lúc: luôn cập nhật trên danh sách mới nhất, không ghi đè dòng khác.
  const latest = useRef(ranges);
  latest.current = ranges;
  const patch = (id: string, next: Partial<AbsenceExtraRange>) => {
    const row = latest.current.find((r) => r.id === id);
    if (!row || (Object.keys(next) as (keyof AbsenceExtraRange)[]).every((key) => row[key] === next[key])) return;
    const updated = latest.current.map((r) => (r.id === id ? { ...r, ...next } : r));
    latest.current = updated;
    onChange(updated);
  };
  const add = () => {
    const last = ranges.length ? ranges[ranges.length - 1] : main;
    onChange([...ranges, { id: `${Date.now()}-${ranges.length}`, ...nextAbsenceWindow(last), shift: null }]);
  };
  return (
    <div data-testid="extra-ranges-absence" className="space-y-2">
      {ranges.map((range, index) => (
        <ExtraRow
          key={range.id}
          index={index}
          range={range}
          loadShift={loadShift}
          disabled={disabled}
          onChange={(next) => patch(range.id, next)}
          onRemove={() => onChange(ranges.filter((r) => r.id !== range.id))}
        />
      ))}
      <div className="flex items-center justify-between">
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-8 gap-1.5 text-xs"
          disabled={disabled || total >= MAX_REQUEST_RANGES}
          onClick={add}
        >
          <Plus className="size-3.5" />
          Thêm khoảng vắng
        </Button>
        {ranges.length > 0 && (
          <span className="text-[12px] text-slate-500">
            Gửi thành một đơn {total} khoảng, duyệt hoặc từ chối cùng lúc.
          </span>
        )}
      </div>
    </div>
  );
}
