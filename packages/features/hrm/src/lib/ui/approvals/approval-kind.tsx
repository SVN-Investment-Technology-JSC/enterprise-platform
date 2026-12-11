'use client';

import type { ComponentType } from 'react';
import {
  ArrowLeftRight,
  Briefcase,
  CheckCircle2,
  Clock3,
  Code,
  FileText,
  Inbox,
  Umbrella,
  UserCog,
  UserX,
  Wallet,
  XCircle,
} from 'lucide-react';

type IconType = ComponentType<{ className?: string }>;

interface KindVisual {
  icon: IconType;
  /** Vòng tròn nhỏ của thẻ thống kê. */
  circle: string;
  /** Nền nhạt của thẻ thống kê khi đang chọn. */
  active: string;
}

/** Hình và màu nhạt của từng loại đơn: nghỉ phép cam, tăng ca tím, công tác xanh lá, giải trình công xanh dương. */
const VISUALS: Record<string, KindVisual> = {
  ALL: { icon: Inbox, circle: 'bg-sky-100 text-sky-600', active: 'border-sky-300 bg-sky-50' },
  LEAVE: { icon: Umbrella, circle: 'bg-orange-100 text-orange-600', active: 'border-orange-300 bg-orange-50' },
  OT: { icon: Clock3, circle: 'bg-violet-100 text-violet-600', active: 'border-violet-300 bg-violet-50' },
  BUSINESS_TRIP: { icon: Briefcase, circle: 'bg-emerald-100 text-emerald-600', active: 'border-emerald-300 bg-emerald-50' },
  ATTENDANCE: { icon: Code, circle: 'bg-blue-100 text-blue-600', active: 'border-blue-300 bg-blue-50' },
  ABSENCE: { icon: UserX, circle: 'bg-rose-100 text-rose-600', active: 'border-rose-300 bg-rose-50' },
  SHIFT_CHANGE: { icon: ArrowLeftRight, circle: 'bg-teal-100 text-teal-600', active: 'border-teal-300 bg-teal-50' },
  ADVANCE: { icon: Wallet, circle: 'bg-amber-100 text-amber-600', active: 'border-amber-300 bg-amber-50' },
  PROFILE: { icon: UserCog, circle: 'bg-slate-200 text-slate-600', active: 'border-slate-300 bg-slate-100' },
  CUSTOM: { icon: FileText, circle: 'bg-slate-200 text-slate-600', active: 'border-slate-300 bg-slate-100' },
};

export const kindVisual = (kind: string): KindVisual => VISUALS[kind] ?? VISUALS['CUSTOM'];

/** Biểu tượng nhỏ trong chip loại đơn. */
export function KindIcon({ kind, className = 'size-3.5' }: { kind: string; className?: string }) {
  const Icon = kindVisual(kind).icon;
  return <Icon className={className} aria-hidden="true" />;
}

/** Biểu tượng của chip trạng thái: chờ duyệt đồng hồ, đã duyệt dấu tích, từ chối dấu X. */
export function StatusIcon({ status, className = 'size-3.5' }: { status: string; className?: string }) {
  if (status === 'APPROVED' || status === 'DISBURSED' || status === 'REPAID') return <CheckCircle2 className={className} aria-hidden="true" />;
  if (status === 'REJECTED' || status === 'CANCELLED' || status === 'REVERSED') return <XCircle className={className} aria-hidden="true" />;
  return <Clock3 className={className} aria-hidden="true" />;
}

