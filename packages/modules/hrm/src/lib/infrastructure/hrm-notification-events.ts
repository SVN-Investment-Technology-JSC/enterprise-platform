import { createIntegrationEvent } from '@enterprise-platform/contracts-integration';
import { randomUUID } from 'node:crypto';

export interface PayslipPublishedEventInput {
  readonly tenantId: string;
  readonly userId: string;
  readonly employeeId: string;
  readonly payslipId: string;
  readonly payrollRunId: string;
  readonly periodLabel: string;
  readonly actorUserId: string;
}

export function payslipPublishedEvent(input: PayslipPublishedEventInput) {
  return createIntegrationEvent({
    id: randomUUID(),
    type: 'hrm.payslip.published',
    version: 1,
    tenantId: input.tenantId,
    source: 'hrm',
    correlationId: input.payslipId,
    payload: {
      userId: input.userId,
      employeeId: input.employeeId,
      payslipId: input.payslipId,
      payrollRunId: input.payrollRunId,
      periodLabel: input.periodLabel,
      actorUserId: input.actorUserId,
    },
  });
}

export interface PayslipFeedbackEventInput {
  readonly tenantId: string;
  readonly payslipId: string;
  readonly actorUserId: string;
  readonly periodLabel: string;
  /** Tóm tắt ngắn hiện ở thông báo (không chép số tiền). */
  readonly summary: string;
}

/** Nhân viên gửi trao đổi/khiếu nại trên phiếu lương: báo người giữ quyền trả lời và người đã phát hành phiếu. */
export function payslipFeedbackSentEvent(
  input: PayslipFeedbackEventInput & { readonly recipientUserIds: readonly string[] },
) {
  return createIntegrationEvent({
    id: randomUUID(),
    type: 'hrm.payslip.feedback.sent',
    version: 1,
    tenantId: input.tenantId,
    source: 'hrm',
    correlationId: input.payslipId,
    payload: {
      payslipId: input.payslipId,
      periodLabel: input.periodLabel,
      summary: input.summary,
      actorUserId: input.actorUserId,
      recipientUserIds: [...input.recipientUserIds],
      notifyPermissions: ['hrm.payroll.payslip.reply'],
    },
  });
}

/** HR trả lời trao đổi trên phiếu lương: báo nhân viên chủ phiếu. */
export function payslipFeedbackRepliedEvent(input: PayslipFeedbackEventInput & { readonly userId: string }) {
  return createIntegrationEvent({
    id: randomUUID(),
    type: 'hrm.payslip.feedback.replied',
    version: 1,
    tenantId: input.tenantId,
    source: 'hrm',
    correlationId: input.payslipId,
    payload: {
      userId: input.userId,
      payslipId: input.payslipId,
      periodLabel: input.periodLabel,
      summary: input.summary,
      actorUserId: input.actorUserId,
    },
  });
}
