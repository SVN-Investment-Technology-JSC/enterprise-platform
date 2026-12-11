'use client';
import { useCallback, useEffect, useState } from 'react';
import { VnNumberInput } from '@enterprise-platform/shared-ui';
import { formatMoneyVnd } from '../hrm-salary-format';
import { linkSalaryFields, usableCurrentSalary, type SalaryRaiseField } from '../salary-raise';

/**
 * Trạng thái hai ô "Tăng (%)" và "Tăng thêm (đ)" liên động với ô mức mới của form (`base`/`setBase`).
 * `resetKey` đổi (mở form khác, đổi nhân viên) thì hai ô về trống. Không có mức hiện tại thì `current` là null và nên ẩn các ô này.
 */
export function useSalaryRaise(currentSalary: number | string | null | undefined, base: string, setBase: (v: string) => void, resetKey = '') {
  const current = usableCurrentSalary(currentSalary);
  const [pct, setPct] = useState('');
  const [delta, setDelta] = useState('');

  useEffect(() => {
    setPct('');
    setDelta('');
  }, [current, resetKey]);

  const edit = useCallback(
    (field: SalaryRaiseField, value: string) => {
      const next = linkSalaryFields(current, field, value, { base, pct, delta });
      setPct(next.pct);
      setDelta(next.delta);
      if (next.base !== base) setBase(next.base);
    },
    [current, base, pct, delta, setBase],
  );

  return { current, pct, delta, edit };
}

/** Ba ô gọn: Mức hiện tại (chỉ đọc), Tăng (%), Tăng thêm (đ). Không hiện khi chưa có mức hiện tại. */
export function SalaryRaiseFields({
  raise,
  gridClassName,
  labelClassName,
  inputClassName,
}: {
  raise: ReturnType<typeof useSalaryRaise>;
  /** Lớp chia cột, vd "@sm:grid-cols-3" (khung có @container) hoặc "sm:grid-cols-3". */
  gridClassName: string;
  labelClassName: string;
  inputClassName: string;
}) {
  if (raise.current === null) return null;
  return (
    <div className={`grid grid-cols-1 gap-3 ${gridClassName}`} data-testid="salary-raise-fields">
      <div className={labelClassName}>
        <span className="block">Mức hiện tại</span>
        <p className="flex min-h-9 items-center truncate font-mono text-[14px] font-bold text-slate-800" data-testid="salary-current">
          {formatMoneyVnd(raise.current)}
        </p>
      </div>
      <label className={labelClassName}>
        <span className="block">Tăng (%)</span>
        <VnNumberInput
          aria-label="Tăng theo phần trăm"
          className={inputClassName}
          value={raise.pct}
          onChange={(v) => raise.edit('pct', v)}
          maxDecimals={2}
          allowNegative
          placeholder="Ví dụ 5"
        />
      </label>
      <label className={labelClassName}>
        <span className="block">Tăng thêm (đ)</span>
        <VnNumberInput
          aria-label="Tăng thêm số tiền"
          className={inputClassName}
          value={raise.delta}
          onChange={(v) => raise.edit('delta', v)}
          maxDecimals={0}
          allowNegative
          placeholder="Ví dụ 500.000"
        />
      </label>
    </div>
  );
}
