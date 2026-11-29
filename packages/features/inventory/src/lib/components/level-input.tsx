'use client';

import { VnNumberInput } from '@enterprise-platform/shared-ui';
import { useEffect, useState, type KeyboardEvent } from 'react';
import { parseLevel } from '../stock-levels.model';

const NUMBER_INPUT_CLASS =
  'h-8 w-full min-w-0 rounded-md border border-slate-200 bg-white px-2 py-1 text-right text-sm tabular-nums outline-none focus-visible:border-blue-600 focus-visible:ring-2 focus-visible:ring-blue-100 disabled:bg-slate-100 aria-invalid:border-red-500';

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

/**
 * Ô sửa nhanh một mức định mức ngay trên dòng. Gõ có dấu chấm ngăn nghìn (10.000), Enter hoặc rời ô thì lưu,
 * Esc trả về giá trị cũ. Sai (âm, tối thiểu lớn hơn tối đa) thì báo đỏ ngay dưới ô và không lưu.
 */
export function LevelInput({
  value,
  label,
  disabled,
  validate,
  onCommit,
}: {
  readonly value: number;
  readonly label: string;
  readonly disabled: boolean;
  readonly validate: (next: number) => string | undefined;
  readonly onCommit: (next: number) => Promise<void> | void;
}) {
  const [draft, setDraft] = useState(String(value));
  const [error, setError] = useState<string>();
  useEffect(() => {
    setDraft(String(value));
    setError(undefined);
  }, [value]);

  const commit = () => {
    const next = parseLevel(draft);
    if (next === value) {
      setError(undefined);
      return;
    }
    const problem = validate(next);
    setError(problem);
    if (!problem) void Promise.resolve(onCommit(next)).catch((reason: unknown) => setError(errorMessage(reason, 'Không lưu được định mức.')));
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      commit();
    } else if (event.key === 'Escape') {
      setDraft(String(value));
      setError(undefined);
    }
  };

  return (
    <div className="flex flex-col gap-0.5" onClick={(event) => event.stopPropagation()}>
      <VnNumberInput
        className={NUMBER_INPUT_CLASS}
        aria-label={label}
        aria-invalid={error ? true : undefined}
        maxDecimals={3}
        disabled={disabled}
        value={draft}
        onChange={setDraft}
        onBlur={commit}
        onKeyDown={onKeyDown}
      />
      {error ? (
        <span role="alert" className="text-xs leading-tight text-red-600">
          {error}
        </span>
      ) : null}
    </div>
  );
}
