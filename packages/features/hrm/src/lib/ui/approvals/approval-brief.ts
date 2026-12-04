/** Hàm thuần cho bản tóm tắt đơn làm thêm giờ của Trợ lý ở màn Đơn từ cần xử lý. */
import type { AssistantBriefRow } from '@enterprise-platform/feature-module-shell';
import { isMine, type ActionAbility, type Row } from './approvals-model';

/** Đơn làm thêm giờ đang chờ người dùng xử lý; số phút là của cả đơn, kể cả đơn nhiều khoảng. */
export function overtimeBriefItems(rows: readonly Row[], ability: ActionAbility): AssistantBriefRow[] {
  return rows
    .filter((r) => r.source.kind === 'OT' && isMine(r, ability))
    .map((r) => ({ id: r.id, minutes: Number(r.totalMinutes ?? r.plannedMinutes) || 0, label: r.employeeName }));
}

/** Đưa các đơn của nhóm vừa chọn lên đầu, để thấy được cả khi danh sách có nhiều trang. */
export function groupFirst(rows: readonly Row[], ids: readonly string[]): Row[] {
  return [...rows.filter((r) => ids.includes(r.id)), ...rows.filter((r) => !ids.includes(r.id))];
}
