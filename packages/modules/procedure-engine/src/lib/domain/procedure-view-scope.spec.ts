import { isProcedureParticipant, isProcedureViewOnly } from './procedure-authorization.js';
import type { ProcedureActor } from './procedure-authorization.js';
import type { ProcedureInstance } from '@enterprise-platform/contracts-procedure-engine';

const instance = (initiatedBy: string) =>
  ({ id: 'i1', initiatedBy, steps: [], delegations: [], subtasks: [] }) as unknown as ProcedureInstance;
const actor = (patch: Partial<ProcedureActor> = {}) =>
  ({ userId: 'assistant', isOverride: false, positionIds: [], organizationUnitIds: [], ...patch }) as unknown as ProcedureActor;

describe('procedure.instance.view_scope', () => {
  it('hồ sơ của người trong phạm vi: thấy được nhưng chỉ đọc', () => {
    const a = actor({ viewScopeUserIds: new Set(['staff']) });
    expect(isProcedureParticipant(instance('staff'), a)).toBe(true);
    expect(isProcedureViewOnly(instance('staff'), a)).toBe(true);
  });

  it('hồ sơ ngoài phạm vi: không thấy', () => {
    const a = actor({ viewScopeUserIds: new Set(['staff']) });
    expect(isProcedureParticipant(instance('ngoai'), a)).toBe(false);
    expect(isProcedureViewOnly(instance('ngoai'), a)).toBe(false);
  });

  it('không có phạm vi thì không thấy hồ sơ người khác; hồ sơ của chính mình vẫn không phải chỉ đọc', () => {
    expect(isProcedureParticipant(instance('staff'), actor())).toBe(false);
    const own = actor({ viewScopeUserIds: new Set(['assistant']) });
    expect(isProcedureParticipant(instance('assistant'), own)).toBe(true);
    expect(isProcedureViewOnly(instance('assistant'), own)).toBe(false);
  });

  it('người có read_all không bị coi là chỉ đọc theo phạm vi', () => {
    const a = actor({ canReadAllInstances: true, viewScopeUserIds: new Set(['staff']) });
    expect(isProcedureViewOnly(instance('staff'), a)).toBe(false);
  });
});
