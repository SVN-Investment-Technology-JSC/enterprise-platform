'use client';

import { useDirectory } from './use-directory';

/**
 * Một dòng trong danh sách gợi ý `@`: họ tên đầy đủ có dấu, kèm chức danh và
 * đơn vị nếu danh bạ có. Khi có người trùng họ tên, `handle` (đã có đuôi phân
 * biệt, xem `mentionHandles`) được hiện thêm để biết chọn xong sẽ chèn gì.
 */
export function MentionOption({ userId, handle }: { userId: string; handle?: string }) {
  const directory = useDirectory();
  const name = directory.nameOf(userId);
  const person = directory.find(userId);
  const detail = [person?.positionName, person?.unitNames[0]].filter(Boolean).join(' · ');
  const showHandle = handle !== undefined && handle !== name.replace(/\s+/g, ' ').trim();
  return (
    <span className="flex min-w-0 flex-col py-1">
      <span className="truncate text-sm">{name}</span>
      {detail || showHandle ? (
        <span className="truncate text-xs text-muted-foreground">
          {showHandle ? `@${handle}` : detail}
        </span>
      ) : null}
    </span>
  );
}
