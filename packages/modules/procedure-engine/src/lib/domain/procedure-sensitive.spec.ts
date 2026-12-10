import type { ProcedureInstance } from '@enterprise-platform/contracts-procedure-engine';
import type { ProcedureActor } from './procedure-authorization.js';
import { isEngagedInInstance, redactSensitiveForActor } from './procedure-sensitive.js';

const base: ProcedureActor = {
  tenantId: 't',
  userId: 'xem',
  membershipId: 'm',
  displayName: 'Người xem',
  canDesign: false,
  canPublish: false,
  canCreateInstances: false,
  isOverride: false,
  organizationUnitIds: [],
  positionIds: [],
};

function instance(overrides: Partial<ProcedureInstance> = {}): ProcedureInstance {
  return {
    id: 'i1',
    code: 'PR-1',
    title: 'Đề nghị chi',
    definitionId: 'd',
    definitionCode: 'D',
    definitionName: 'Đề nghị chi',
    definitionVersion: 1,
    status: 'running',
    initiatedBy: 'nguoi-tao',
    startedAt: '2026-12-01T00:00:00.000Z',
    activity: [],
    attributeValues: {
      'process:so_tien': {
        value: { type: 'money', value: 5_000_000 },
        enteredBy: 'nguoi-tao',
        enteredAt: '2026-12-01T00:00:00.000Z',
      },
      'process:ly_do': {
        value: { type: 'text', value: 'Mua vật tư' },
        enteredBy: 'nguoi-tao',
        enteredAt: '2026-12-01T00:00:00.000Z',
      },
    },
    steps: [
      {
        id: 's1',
        definitionStepId: 'ds1',
        key: 'KT',
        order: 1,
        name: 'Kế toán',
        status: 'active',
        currentRoleStage: 'R',
        assignments: [
          { id: 'a1', role: 'R', subjectType: 'user', subjectId: 'ke-toan' },
          { id: 'a2', role: 'I', subjectType: 'user', subjectId: 'theo-doi' },
        ],
        financeVoucher: {
          activation: 1,
          state: 'linked',
          requestedAt: '2026-12-01T00:00:00.000Z',
          amount: 5_000_000,
        },
      },
    ],
    ...overrides,
  };
}

describe('redactSensitiveForActor', () => {
  it('thiếu read_sensitive và không tham gia: che số tiền, giữ trường khác', () => {
    const result = redactSensitiveForActor(instance(), { ...base, canReadSensitive: false, canReadAllInstances: true });
    expect(result.attributeValues).not.toHaveProperty(['process:so_tien']);
    expect(result.attributeValues?.['process:ly_do']?.value).toEqual({ type: 'text', value: 'Mua vật tư' });
    expect(result.steps[0]?.financeVoucher).not.toHaveProperty('amount');
    expect(result.steps[0]?.financeVoucher?.state).toBe('linked');
    expect(result.sensitiveRedacted).toBe(true);
  });

  it('quản trị can thiệp (override) thiếu read_sensitive vẫn bị che', () => {
    const result = redactSensitiveForActor(instance(), { ...base, canReadSensitive: false, isOverride: true });
    expect(result.sensitiveRedacted).toBe(true);
  });

  it('không che khi có quyền hoặc cờ vắng (lời gọi nội bộ, test cũ)', () => {
    const original = instance();
    expect(redactSensitiveForActor(original, { ...base, canReadSensitive: true })).toBe(original);
    expect(redactSensitiveForActor(original, base)).toBe(original);
  });

  it('người khởi tạo, người giữ vai R, người nộp hộ vẫn thấy số tiền dù thiếu quyền', () => {
    const original = instance({ createdOnBehalfBy: { userId: 'nop-ho', name: 'Nộp hộ' } });
    for (const userId of ['nguoi-tao', 'ke-toan', 'nop-ho']) {
      const actor = { ...base, userId, canReadSensitive: false };
      expect(isEngagedInInstance(original, actor)).toBe(true);
      expect(redactSensitiveForActor(original, actor)).toBe(original);
    }
  });

  it('người chỉ theo dõi (vai I) thiếu quyền thì bị che', () => {
    const actor = { ...base, userId: 'theo-doi', canReadSensitive: false };
    expect(isEngagedInInstance(instance(), actor)).toBe(false);
    expect(redactSensitiveForActor(instance(), actor).sensitiveRedacted).toBe(true);
  });

  it('không sửa bản gốc', () => {
    const original = instance();
    redactSensitiveForActor(original, { ...base, canReadSensitive: false });
    expect(original.attributeValues).toHaveProperty(['process:so_tien']);
    expect(original.steps[0]?.financeVoucher?.amount).toBe(5_000_000);
  });
});
