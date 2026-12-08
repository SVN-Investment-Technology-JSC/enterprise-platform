'use client';

import { useMemo } from 'react';
import { AppIcon } from '@enterprise-platform/shared-ui';
import { Building2, CalendarDays, ClipboardCheck, GitFork, Landmark, ListChecks, Mail, Package, Users, Wrench } from 'lucide-react';

/**
 * Icon của Bảng điều khiển có thể thay bằng icon thương hiệu. Bảng điều khiển là
 * server component nên không truyền được component lucide làm `fallback` trực
 * tiếp; các bao bọc client này giữ nguyên icon cũ khi quản trị chưa gán icon.
 */

export function UsersQuickIcon() {
  return <AppIcon slot="nav.users" fallback={Users} className="size-4" />;
}

export function OrganizationQuickIcon() {
  return <AppIcon slot="nav.organization" fallback={Building2} className="size-4" />;
}

export function ApplicationsQuickIcon() {
  return <AppIcon slot="nav.applications" fallback={Package} className="size-4" />;
}

export function ApprovalsCardIcon() {
  return <AppIcon slot="dashboard.approvals" fallback={ClipboardCheck} className="size-4" />;
}

export function CalendarCardIcon() {
  return <AppIcon slot="module.calendar" fallback={CalendarDays} className="size-4" />;
}

export function CorrespondenceCardIcon() {
  return <AppIcon slot="module.correspondence" fallback={Mail} className="size-4" />;
}

export function ProcedureTasksCardIcon() {
  return <AppIcon slot="dashboard.procedure-tasks" fallback={GitFork} className="size-4" />;
}

export function WorkTodoCardIcon() {
  return <AppIcon slot="dashboard.work-todo" fallback={ListChecks} className="size-4" />;
}

export function MaintenanceIncidentsCardIcon() {
  return <AppIcon slot="dashboard.maintenance-incidents" fallback={Wrench} className="size-4" />;
}

export function FinanceTasksCardIcon() {
  return <AppIcon slot="dashboard.finance-tasks" fallback={Landmark} className="size-4" />;
}

export function LowStockCardIcon() {
  return <AppIcon slot="dashboard.low-stock" fallback={Package} className="size-4" />;
}

/** Ô vuông đầu dòng trong 'Tình hình vận hành': icon thương hiệu nếu đã gán, chưa gán thì chữ viết tắt như cũ. */
export function OpsBadgeIcon({ slot, abbr }: { slot: 'dashboard.ops.procedure' | 'dashboard.ops.maintenance' | 'dashboard.ops.inventory'; abbr: string }) {
  const Fallback = useMemo(() => {
    const Abbr = () => <>{abbr}</>;
    return Abbr;
  }, [abbr]);
  return <AppIcon slot={slot} fallback={Fallback} size={16} />;
}
