'use client';

import { useRef, type ReactNode } from 'react';
import { cn } from './cn';
import { useFillViewportHeight } from './use-fill-viewport';

/**
 * Khung của một màn danh sách: chiếm đúng phần màn hình còn lại (từ mép trên của nó tới đáy), nên trang không cuộn dọc.
 * Bên trong xếp theo cột: thanh lọc và tiêu đề ở trên, phần thân `flex-1 min-h-0` (bảng cuộn trong đó), chân phân trang
 * ở dưới luôn thấy. Dùng với `DataTable` (phần bảng truyền `className="min-h-0 flex-1"`).
 *
 * Màn quá thấp thì khung giữ `minHeight` và trang cuộn như thường (bất khả kháng).
 */
export function FillCard({
  children,
  className,
  minHeight = 360,
  /** Đổi giá trị này để đo lại khi khung xuất hiện về sau (ví dụ chỉ có ở một tab). */
  trigger,
}: {
  readonly children: ReactNode;
  readonly className?: string;
  readonly minHeight?: number;
  readonly trigger?: unknown;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useFillViewportHeight(ref, minHeight, trigger, 16);
  return (
    <div ref={ref} className={cn('flex min-h-0 flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm', className)}>
      {children}
    </div>
  );
}
