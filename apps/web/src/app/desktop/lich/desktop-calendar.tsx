'use client';

import { expandTenantActions, isTenantAdmin } from '@enterprise-platform/contracts-identity';
import { CalendarScreen } from '@enterprise-platform/feature-calendar';
import { DesktopPageFrame, type DesktopPrincipal } from '@enterprise-platform/shared-ui';

/** Đường dẫn trang Lịch của trợ lý máy tính (app web gốc, không có basePath). */
export const DESKTOP_CALENDAR_PATH = '/desktop/lich';

/**
 * Cùng luật xem Lịch biểu của trang `/calendar`: quản trị tenant (theo vai trò hoặc `tenant.manage`) luôn xem được, người khác cần
 * `core.calendar.read`. Chi tiết (ai thấy lịch của ai, lịch điều xe) do máy chủ quyết định như web.
 */
export function canReadCalendar(principal: DesktopPrincipal): boolean {
  const permissions = principal.permissions ?? [];
  return isTenantAdmin(principal.roles) || permissions.includes('tenant.manage') || expandTenantActions([...permissions]).includes('core.calendar.read');
}

/**
 * Khu Lịch của trợ lý máy tính: màn Lịch biểu của web (lịch tuần/tháng của tôi, tạo lịch, và lịch điều xe theo quyền) trong khung riêng,
 * không có thanh bên của web. Phòng họp không đưa vào vì đã có ở khu Họp của trợ lý.
 */
export function DesktopCalendar({ search }: { readonly search: string }) {
  return (
    <DesktopPageFrame
      path={DESKTOP_CALENDAR_PATH}
      search={search}
      title="Lịch"
      allow={(principal) => (canReadCalendar(principal) ? null : 'Bạn không có quyền xem Lịch biểu.')}
    >
      {() => <CalendarScreen hideRooms embedded />}
    </DesktopPageFrame>
  );
}
