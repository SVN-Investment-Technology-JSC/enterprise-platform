import type { Pool } from 'pg';
import { directBindingOf } from './hrm-approval-policy';
import { recordDirectApproval, requiresAllDirectApprovers } from './hrm-direct-approval';

const row = (extra: Record<string, unknown> = {}) => ({
  sub_type_code: null,
  mode: 'DIRECT',
  fallback_position_id: 'pos-fb',
  direct_approver_source: 'POSITION',
  approver_position_id: 'pos-a',
  ...extra,
});

describe('Duyệt trực tiếp nhiều người: cấu hình và tenant chưa áp migration', () => {
  it('đọc chế độ từ cấu hình; thiếu cột (chưa migration) hoặc chỉ một người duyệt là ANY', () => {
    expect(directBindingOf([row({ direct_approval_mode: 'ALL' })], null)?.approvalMode).toBe('ALL');
    expect(directBindingOf([row()], null)?.approvalMode).toBeUndefined();
    expect(requiresAllDirectApprovers(directBindingOf([row({ direct_approval_mode: 'ALL' })], null))).toBe(true);
    expect(requiresAllDirectApprovers(directBindingOf([row()], null))).toBe(false);
    expect(
      requiresAllDirectApprovers(directBindingOf([row({ direct_approval_mode: 'ALL', fallback_position_id: null })], null)),
    ).toBe(false);
  });

  it('tenant chưa áp migration 0091: không đọc cấu hình, không ghi gì, giữ hành vi cũ', async () => {
    const query = jest.fn(async () => ({ rows: [{ ready: false }] }));
    const outcome = await recordDirectApproval({ query } as unknown as Pool, {
      tenantId: 't',
      kind: 'leave',
      requestId: 'r',
      actorUserId: 'u',
      approveAll: false,
      isManagerByScope: async () => false,
    });
    expect(outcome).toEqual({ status: 'not_applicable' });
    expect(query).toHaveBeenCalledTimes(1);
  });
});
