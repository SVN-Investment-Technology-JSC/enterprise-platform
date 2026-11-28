import { LEAD_STATUS_LABELS, type Lead, type LeadStatus } from '@enterprise-platform/contracts-crm';
import type { StepItem } from '../ui/steps';

export const LEAD_STATUS_TONE: Readonly<Record<LeadStatus, 'info' | 'warning' | 'neutral' | 'success'>> = {
  NEW: 'info',
  WORKING: 'warning',
  DISQUALIFIED: 'neutral',
  CONVERTED: 'success',
};

/** Trạng thái người dùng tự đặt được khi sửa lead; "Đã chuyển đổi" chỉ có qua thao tác chuyển đổi. */
export const EDITABLE_LEAD_STATUS_LABELS: Readonly<Record<Exclude<LeadStatus, 'CONVERTED'>, string>> = {
  NEW: LEAD_STATUS_LABELS.NEW,
  WORKING: LEAD_STATUS_LABELS.WORKING,
  DISQUALIFIED: LEAD_STATUS_LABELS.DISQUALIFIED,
};

/** Lead còn chuyển thành khách hàng và dự án được (chưa chuyển, chưa bị loại). */
export function canConvertLead(lead: Pick<Lead, 'status'>): boolean {
  return lead.status === 'NEW' || lead.status === 'WORKING';
}

/**
 * Các bước của một lead: Mới, Đang chăm sóc, rồi Chuyển thành khách hàng (xanh) hoặc Không tiềm năng (đỏ).
 * `convertedOn` là ngày chuyển đổi đã định dạng để hiện dưới bước cuối.
 */
export function leadSteps(lead: Pick<Lead, 'status'>, convertedOn?: string): StepItem[] {
  const { status } = lead;
  const finalStep: StepItem =
    status === 'DISQUALIFIED'
      ? { id: 'final', label: LEAD_STATUS_LABELS.DISQUALIFIED, state: 'rejected' }
      : { id: 'final', label: 'Chuyển thành khách hàng', state: status === 'CONVERTED' ? 'done' : 'pending', sub: status === 'CONVERTED' ? convertedOn : undefined };
  return [
    { id: 'NEW', label: LEAD_STATUS_LABELS.NEW, state: status === 'NEW' ? 'current' : 'done' },
    { id: 'WORKING', label: LEAD_STATUS_LABELS.WORKING, state: status === 'NEW' ? 'pending' : status === 'WORKING' ? 'current' : 'done' },
    finalStep,
  ];
}

export type LeadStatusFilter = LeadStatus | '';

/** Câu cho bảng trống theo bộ lọc. */
export function leadEmptyTitle(status: LeadStatusFilter, filtered: boolean): string {
  if (status === 'CONVERTED') return 'Chưa có lead nào được chuyển đổi';
  if (status === 'DISQUALIFIED') return 'Không có lead nào bị loại';
  if (filtered) return 'Không có lead phù hợp bộ lọc';
  return 'Chưa có lead nào';
}

export interface ConvertForm {
  readonly opportunityName: string;
  readonly expectedValue: string;
  readonly expectedCloseDate: string;
}

/** Thân yêu cầu chuyển đổi: tên trống thì máy chủ lấy tên lead; giá trị là chuỗi chuẩn của ô số. */
export function convertLeadBody(form: ConvertForm): { opportunityName: string | null; expectedValue: number | null; expectedCloseDate: string | null } {
  const value = form.expectedValue.trim();
  const amount = value ? Number(value) : null;
  return {
    opportunityName: form.opportunityName.trim() || null,
    expectedValue: amount === null || !Number.isFinite(amount) ? null : amount,
    expectedCloseDate: form.expectedCloseDate || null,
  };
}
