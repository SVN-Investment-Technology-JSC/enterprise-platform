import type { ProcedureDefinition } from '@enterprise-platform/contracts-procedure-engine';
import { procedureApprovalModeNotes, procedureMultiApproverWarnings } from './hrm-procedure-api';
import { buildApprovalRouteItems } from './hrm-approval-route';

const D = '44444444-4444-4444-8444-444444444444';

function definitionWith(approval: Partial<ProcedureDefinition['steps'][number]>): ProcedureDefinition {
  return {
    id: D,
    name: 'Duyệt đơn nghỉ',
    steps: [
      { id: 's1', key: 'S', name: 'Nộp đơn', order: 1, assignments: [{ id: 'x', role: 'S', subjectType: 'everyone', subjectId: 'everyone' }] },
      {
        id: 's2',
        key: 'A',
        name: 'Phê duyệt',
        order: 2,
        assignments: [
          { id: 'a1', role: 'A', subjectType: 'user', subjectId: 'u1', subjectLabel: 'Nguyễn A' },
          { id: 'a2', role: 'A', subjectType: 'user', subjectId: 'u2', subjectLabel: 'Trần B' },
        ],
        ...approval,
      },
    ],
  } as unknown as ProcedureDefinition;
}

describe('Tóm tắt / cảnh báo cách duyệt khi một bước có nhiều người duyệt (HRM)', () => {
  it('bước 2 người duyệt: mặc định là một trong hai, đặt all là cả hai phải duyệt', () => {
    expect(procedureApprovalModeNotes(definitionWith({}))).toEqual([
      'Bước 2 “Phê duyệt”: 2 người phê duyệt — một trong hai người duyệt là đủ',
    ]);
    expect(procedureApprovalModeNotes(definitionWith({ approvalMode: 'all' }))).toEqual([
      'Bước 2 “Phê duyệt”: 2 người phê duyệt — cả hai phải duyệt',
    ]);
  });

  it('không có bước nhiều người duyệt thì không có tóm tắt', () => {
    const single = definitionWith({
      assignments: [{ id: 'a1', role: 'A', subjectType: 'user', subjectId: 'u1' }],
    });
    expect(procedureApprovalModeNotes(single)).toEqual([]);
    expect(procedureMultiApproverWarnings(single)).toEqual([]);
  });

  it('cảnh báo khi mơ hồ: all với chức danh (một người giữ chức danh là đủ) hoặc all chỉ có một người duyệt', () => {
    expect(
      procedureMultiApproverWarnings(
        definitionWith({
          approvalMode: 'all',
          assignments: [
            { id: 'a1', role: 'A', subjectType: 'user', subjectId: 'u1' },
            { id: 'a2', role: 'A', subjectType: 'position', subjectId: 'p1', subjectLabel: 'Trưởng phòng' },
          ],
        }),
      )[0],
    ).toContain('chỉ cần một người giữ chức danh đó duyệt');
    expect(
      procedureMultiApproverWarnings(
        definitionWith({ approvalMode: 'all', assignments: [{ id: 'a1', role: 'A', subjectType: 'user', subjectId: 'u1' }] }),
      )[0],
    ).toContain('tuỳ chọn chưa có tác dụng');
    expect(procedureMultiApproverWarnings(definitionWith({ approvalMode: 'all' }))).toEqual([]);
  });

  it('dòng cấu hình theo quy trình mang tóm tắt của quy trình được gán; dòng DIRECT thì không', () => {
    const items = buildApprovalRouteItems(
      {
        bindings: [
          {
            id: 'b1',
            request_kind: 'leave',
            sub_type_code: null,
            mode: 'PROCEDURE',
            procedure_definition_id: D,
            configuration_status: 'ACTIVE',
          },
        ],
        reasons: [],
      } as unknown as Parameters<typeof buildApprovalRouteItems>[0],
      new Map([[D, 'Duyệt đơn nghỉ']]),
      new Map(),
      new Map([[D, ['Bước 2 “Phê duyệt”: 2 người phê duyệt — cả hai phải duyệt']]]),
    );
    expect(items.find((item) => item.requestKind === 'leave')?.procedureApprovalNotes).toEqual([
      'Bước 2 “Phê duyệt”: 2 người phê duyệt — cả hai phải duyệt',
    ]);
    expect(items.find((item) => item.requestKind === 'ot')?.procedureApprovalNotes).toBeUndefined();
  });
});
