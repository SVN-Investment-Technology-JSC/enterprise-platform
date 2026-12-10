'use client';

import Link from 'next/link';
import type { HrmBoardDay } from '@enterprise-platform/contracts-hrm';
import { absenceSuggestionHref, absenceSuggestionLabel } from '../absence-model';

/**
 * Nút ngắn "Tạo đơn vắng mặt" ngay trên ngày có đi trễ, về sớm, khoảng trống giữa ca hoặc vắng cả ca mà chưa có đơn phủ.
 * Bấm mở form đơn vắng mặt điền sẵn ngày và khoảng giờ; người dùng chỉ chọn lý do rồi gửi. Không tự tạo hay tự duyệt đơn nào.
 * `employeeId` có khi xem bảng công của người khác: form mở theo luồng tạo đơn hộ (cần quyền và lý do tạo hộ).
 * `canCreate` false (không có quyền tạo đơn cho mình, hoặc tạo hộ người khác) thì không hiện nút nào.
 */
export function AbsenceSuggestions({ day, employeeId, canCreate = true }: { day: HrmBoardDay; employeeId?: string; canCreate?: boolean }) {
  const items = day.absenceSuggestions ?? [];
  if (!canCreate || !items.length) return null;
  return (
    <section aria-label="Gợi ý tạo đơn vắng mặt" data-testid="absence-suggestions" className="flex flex-wrap items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2">
      {items.map((item) => (
        <Link
          key={`${item.kind}-${item.from}-${item.to}`}
          href={absenceSuggestionHref(day.date, item, employeeId)}
          className="inline-flex h-7 items-center rounded-md border border-rose-300 bg-white px-2 text-[11px] font-semibold text-rose-700 hover:bg-rose-100"
        >
          Tạo đơn vắng mặt {absenceSuggestionLabel(item)}
        </Link>
      ))}
    </section>
  );
}
