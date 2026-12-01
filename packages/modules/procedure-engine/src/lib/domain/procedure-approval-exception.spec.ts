import type {
  ProcedureApprovalException,
  ProcedureDefinition,
  ProcedureInstanceStep,
  ProcedureRaciAssignment,
  ProcedureRaciRole,
  ProcedureResolvedApprovalException,
  ProcedureStepDefinition,
} from '@enterprise-platform/contracts-procedure-engine';
import {
  applyApprovalExceptions,
  collectApprovalExceptionIssues,
  describeExemption,
  exceptionApprovalField,
  findBlockedApprovalExceptionChanges,
  matchApprovalExceptions,
  normalizeStepExceptionApproval,
  restoreExemptedAssignments,
  snapshotApprovalExceptions,
} from './procedure-approval-exception.js';

const assignment = (
  id: string,
  role: ProcedureRaciRole,
  subjectId: string,
  subjectType: ProcedureRaciAssignment['subjectType'] = 'position',
): ProcedureRaciAssignment => ({ id, role, subjectType, subjectId, subjectLabel: subjectId });

const resolved = (
  id: string,
  role: 'R' | 'A' | 'C',
  subjectId: string,
  subjectType: 'user' | 'position' = 'position',
): ProcedureResolvedApprovalException => ({
  id,
  name: `Ngoại lệ ${id}`,
  role,
  subject: { subjectType, subjectId, subjectLabel: `Người ${subjectId}` },
});

const catalogItem = (
  id: string,
  role: 'R' | 'A' | 'C',
  subjectId: string,
  isActive = true,
): ProcedureApprovalException => ({
  id,
  name: `Ngoại lệ ${id}`,
  role,
  subject: { subjectType: 'position', subjectId, subjectLabel: `Người ${subjectId}` },
  isActive,
  sortOrder: 1,
});

function instanceStep(
  assignments: ProcedureRaciAssignment[],
  exceptions: ProcedureResolvedApprovalException[] | undefined,
  extra: Partial<ProcedureInstanceStep> = {},
): ProcedureInstanceStep {
  return {
    id: 'si-1',
    definitionStepId: 'd-1',
    key: 'B2',
    order: 2,
    name: 'Bước 2',
    status: 'pending',
    currentRoleStage: null,
    assignments,
    ...(exceptions ? { exceptionApproval: { enabled: true, exceptionIds: exceptions.map((item) => item.id), resolved: exceptions } } : {}),
    ...extra,
  };
}

function definitionStep(
  assignments: ProcedureRaciAssignment[],
  exceptionIds: string[] | undefined,
  extra: Partial<ProcedureStepDefinition> = {},
): ProcedureStepDefinition {
  return {
    id: 's-1',
    key: 'B2',
    order: 2,
    name: 'Bước 2',
    assignments,
    ...(exceptionIds ? { exceptionApproval: { enabled: true, exceptionIds } } : {}),
    ...extra,
  };
}

describe('matchApprovalExceptions', () => {
  it('khớp đúng vai, loại chủ thể và id', () => {
    const matches = matchApprovalExceptions(
      [assignment('a1', 'R', 'tgd'), assignment('a2', 'A', 'tgd'), assignment('a3', 'R', 'ke-toan')],
      [resolved('e1', 'R', 'tgd')],
    );
    expect(matches.map((match) => match.assignment.id)).toEqual(['a1']);
  });

  it('sai loại chủ thể thì không khớp dù trùng id', () => {
    const matches = matchApprovalExceptions([assignment('a1', 'R', 'x', 'user')], [resolved('e1', 'R', 'x', 'position')]);
    expect(matches).toEqual([]);
  });
});

describe('applyApprovalExceptions', () => {
  it('bước tắt hoặc không có ngoại lệ: không đổi gì (hồ sơ cũ chạy như trước)', () => {
    const step = instanceStep([assignment('a1', 'R', 'tgd')], undefined);
    expect(applyApprovalExceptions(step)).toEqual([]);
    expect(step.assignments).toHaveLength(1);
    expect(step.exemptions).toBeUndefined();
    expect(step.exceptionOriginalAssignments).toBeUndefined();
  });

  it('bỏ pha R khớp và ghi exemptions', () => {
    const step = instanceStep(
      [assignment('a1', 'R', 'tgd'), assignment('a2', 'A', 'ke-toan')],
      [resolved('e1', 'R', 'tgd')],
    );
    const result = applyApprovalExceptions(step);
    expect(result).toEqual([
      {
        exceptionId: 'e1',
        name: 'Ngoại lệ e1',
        assignmentId: 'a1',
        role: 'R',
        subject: { subjectType: 'position', subjectId: 'tgd', subjectLabel: 'Người tgd' },
      },
    ]);
    expect(step.assignments.map((item) => item.id)).toEqual(['a2']);
    expect(step.exceptionOriginalAssignments?.map((item) => item.id)).toEqual(['a1', 'a2']);
  });

  it('sai vai: không bỏ (ngoại lệ R nhưng assignment là A)', () => {
    const step = instanceStep([assignment('a1', 'A', 'tgd')], [resolved('e1', 'R', 'tgd')]);
    expect(applyApprovalExceptions(step)).toEqual([]);
    expect(step.assignments).toHaveLength(1);
  });

  it('sai người: không bỏ', () => {
    const step = instanceStep([assignment('a1', 'R', 'ke-toan')], [resolved('e1', 'R', 'tgd')]);
    expect(applyApprovalExceptions(step)).toEqual([]);
  });

  it('nhiều ngoại lệ cùng lúc: bỏ đủ các pha khớp, pha khác giữ nguyên', () => {
    const step = instanceStep(
      [assignment('a1', 'R', 'tgd'), assignment('a2', 'C', 'pho'), assignment('a3', 'A', 'khac')],
      [resolved('e1', 'R', 'tgd'), resolved('e2', 'C', 'pho')],
    );
    expect(applyApprovalExceptions(step).map((item) => item.assignmentId)).toEqual(['a1', 'a2']);
    expect(step.assignments.map((item) => item.id)).toEqual(['a3']);
  });

  it('hết pha thì bước không còn assignment pha nào (để máy chạy tự hoàn tất)', () => {
    const step = instanceStep([assignment('a1', 'R', 'tgd'), assignment('a2', 'I', 'xem')], [resolved('e1', 'R', 'tgd')]);
    expect(applyApprovalExceptions(step)).toHaveLength(1);
    expect(step.assignments.map((item) => item.role)).toEqual(['I']);
  });

  it('bước tích hợp hoặc có quy trình nối tiếp không bao giờ bị bỏ hết pha', () => {
    const linked = instanceStep([assignment('a1', 'R', 'tgd')], [resolved('e1', 'R', 'tgd')], {
      linkedDefinitionId: 'next-def',
    });
    expect(applyApprovalExceptions(linked)).toEqual([]);
    expect(linked.assignments).toHaveLength(1);
    const finance = instanceStep([assignment('a1', 'R', 'tgd')], [resolved('e1', 'R', 'tgd')], {
      integration: { module: 'finance', action: 'voucher', voucherKind: 'PAYMENT' },
    });
    expect(applyApprovalExceptions(finance)).toEqual([]);
  });

  it('bước tích hợp vẫn bỏ được pha khi còn pha khác', () => {
    const finance = instanceStep(
      [assignment('a1', 'R', 'tgd'), assignment('a2', 'A', 'ke-toan')],
      [resolved('e1', 'R', 'tgd')],
      { integration: { module: 'finance', action: 'voucher', voucherKind: 'PAYMENT' } },
    );
    expect(applyApprovalExceptions(finance)).toHaveLength(1);
  });

  it('áp lần hai (kích hoạt lại) không nhân đôi hay làm mất assignment', () => {
    const step = instanceStep(
      [assignment('a1', 'R', 'tgd'), assignment('a2', 'A', 'ke-toan')],
      [resolved('e1', 'R', 'tgd')],
    );
    applyApprovalExceptions(step);
    applyApprovalExceptions(step);
    expect(step.assignments.map((item) => item.id)).toEqual(['a2']);
    expect(step.exceptionOriginalAssignments?.map((item) => item.id)).toEqual(['a1', 'a2']);
    expect(step.exemptions).toHaveLength(1);
  });
});

describe('restoreExemptedAssignments', () => {
  it('phục hồi đúng assignment gốc theo thứ tự và xoá dấu vết', () => {
    const step = instanceStep(
      [assignment('a1', 'R', 'tgd'), assignment('a2', 'A', 'ke-toan')],
      [resolved('e1', 'R', 'tgd')],
    );
    applyApprovalExceptions(step);
    restoreExemptedAssignments(step);
    expect(step.assignments.map((item) => item.id)).toEqual(['a1', 'a2']);
    expect(step.exemptions).toBeUndefined();
    expect(step.exceptionOriginalAssignments).toBeUndefined();
  });

  it('bước chưa áp ngoại lệ: không đổi gì', () => {
    const step = instanceStep([assignment('a1', 'R', 'tgd')], undefined);
    restoreExemptedAssignments(step);
    expect(step.assignments).toHaveLength(1);
  });
});

describe('describeExemption', () => {
  it('ghi đúng mẫu nhật ký', () => {
    expect(
      describeExemption({
        exceptionId: 'e1',
        name: 'Ngoại lệ 1',
        assignmentId: 'a1',
        role: 'R',
        subject: { subjectType: 'position', subjectId: 'tgd', subjectLabel: 'Tổng Giám đốc' },
      }),
    ).toBe('Bỏ qua pha R của Tổng Giám đốc theo Ngoại lệ 1');
  });
});

describe('normalizeStepExceptionApproval / exceptionApprovalField', () => {
  it('vắng hoặc tắt thì bỏ hẳn trường', () => {
    expect(normalizeStepExceptionApproval(undefined)).toBeUndefined();
    expect(normalizeStepExceptionApproval({ enabled: false, exceptionIds: ['e1'] })).toBeUndefined();
    expect(exceptionApprovalField({ enabled: false })).toEqual({});
  });

  it('bật: làm sạch id, bỏ trùng, không nhận resolved từ client', () => {
    expect(
      normalizeStepExceptionApproval({
        enabled: true,
        exceptionIds: [' e1 ', 'e1', '', 3, 'e2'],
        resolved: [{ id: 'giả' }],
      }),
    ).toEqual({ enabled: true, exceptionIds: ['e1', 'e2'] });
  });

  it('bật nhưng chưa chọn gì vẫn giữ trạng thái bật để lúc công bố báo lỗi', () => {
    expect(normalizeStepExceptionApproval({ enabled: true })).toEqual({ enabled: true, exceptionIds: [] });
  });
});

describe('collectApprovalExceptionIssues', () => {
  const catalog = { items: [catalogItem('e1', 'R', 'tgd'), catalogItem('off', 'R', 'tgd', false)] };

  it('bước không bật: không có vấn đề', () => {
    const issues = collectApprovalExceptionIssues({ steps: [definitionStep([assignment('a1', 'R', 'tgd')], undefined)] }, catalog);
    expect(issues).toEqual({ errors: [], warnings: [] });
  });

  it('bật mà chưa chọn: lỗi', () => {
    const issues = collectApprovalExceptionIssues({ steps: [definitionStep([assignment('a1', 'R', 'tgd')], [])] }, catalog);
    expect(issues.errors[0]?.message).toContain('chưa chọn ngoại lệ nào');
  });

  it('ngoại lệ không tồn tại: lỗi; đã tắt: lỗi nêu tên', () => {
    const missing = collectApprovalExceptionIssues(
      { steps: [definitionStep([assignment('a1', 'R', 'tgd')], ['khong-co'])] },
      catalog,
    );
    expect(missing.errors).toHaveLength(1);
    const off = collectApprovalExceptionIssues({ steps: [definitionStep([assignment('a1', 'R', 'tgd')], ['off'])] }, catalog);
    expect(off.errors[0]?.message).toContain('Ngoại lệ off');
    expect(off.errors[0]?.message).toContain('đã tắt');
  });

  it('danh mục vắng mặt coi như rỗng: bước bật bị lỗi', () => {
    const issues = collectApprovalExceptionIssues({ steps: [definitionStep([assignment('a1', 'R', 'tgd')], ['e1'])] }, undefined);
    expect(issues.errors).toHaveLength(1);
  });

  it('không khớp assignment nào: cảnh báo, không phải lỗi', () => {
    const issues = collectApprovalExceptionIssues({ steps: [definitionStep([assignment('a1', 'R', 'ke-toan')], ['e1'])] }, catalog);
    expect(issues.errors).toEqual([]);
    expect(issues.warnings[0]?.message).toContain('không khớp phân công nào');
  });

  it('làm bước hết pha: cảnh báo, không phải lỗi', () => {
    const issues = collectApprovalExceptionIssues({ steps: [definitionStep([assignment('a1', 'R', 'tgd')], ['e1'])] }, catalog);
    expect(issues.errors).toEqual([]);
    expect(issues.warnings[0]?.message).toContain('bỏ hết pha');
  });

  it('còn pha khác: không cảnh báo hết pha', () => {
    const issues = collectApprovalExceptionIssues(
      { steps: [definitionStep([assignment('a1', 'R', 'tgd'), assignment('a2', 'A', 'ke-toan')], ['e1'])] },
      catalog,
    );
    expect(issues).toEqual({ errors: [], warnings: [] });
  });

  it('bước tích hợp bị bỏ hết pha: cảnh báo nói ngoại lệ không được áp', () => {
    const issues = collectApprovalExceptionIssues(
      {
        steps: [
          definitionStep([assignment('a1', 'R', 'tgd')], ['e1'], {
            integration: { module: 'finance', action: 'voucher', voucherKind: 'PAYMENT' },
          }),
        ],
      },
      catalog,
    );
    expect(issues.warnings[0]?.message).toContain('không được áp');
  });
});

describe('snapshotApprovalExceptions', () => {
  it('chụp tên, vai, người; sửa danh mục sau đó không đổi bản đã chụp', () => {
    const catalog = { items: [catalogItem('e1', 'R', 'tgd')] };
    const steps = [definitionStep([assignment('a1', 'R', 'tgd')], ['e1']), definitionStep([assignment('a2', 'A', 'x')], undefined)];
    snapshotApprovalExceptions(steps, catalog);
    expect(steps[0]?.exceptionApproval?.resolved).toEqual([
      {
        id: 'e1',
        name: 'Ngoại lệ e1',
        role: 'R',
        subject: { subjectType: 'position', subjectId: 'tgd', subjectLabel: 'Người tgd' },
      },
    ]);
    expect(steps[1]?.exceptionApproval).toBeUndefined();
    // Đổi danh mục: bản chụp là bản sao độc lập.
    const edited = { items: [{ ...catalogItem('e1', 'A', 'khac'), name: 'Tên mới' }] };
    expect(edited.items[0]?.name).toBe('Tên mới');
    expect(steps[0]?.exceptionApproval?.resolved?.[0]?.name).toBe('Ngoại lệ e1');
    expect(steps[0]?.exceptionApproval?.resolved?.[0]?.role).toBe('R');
  });
});

describe('findBlockedApprovalExceptionChanges', () => {
  const definition = (name: string, status: ProcedureDefinition['status'], ids: string[], deletedAt?: string) =>
    ({
      id: name,
      name,
      status,
      deletedAt,
      steps: [definitionStep([assignment('a1', 'R', 'tgd')], ids)],
    }) as unknown as ProcedureDefinition;

  it('xoá ngoại lệ đang dùng: bị chặn, nêu tên quy trình', () => {
    const blocked = findBlockedApprovalExceptionChanges([definition('Mua hàng', 'published', ['e1'])], { items: [] });
    expect(blocked).toEqual([{ exceptionId: 'e1', exceptionName: 'e1', definitionNames: ['Mua hàng'] }]);
  });

  it('tắt ngoại lệ đang dùng: bị chặn; giữ nguyên bật thì không', () => {
    const defs = [definition('Mua hàng', 'draft', ['e1'])];
    expect(findBlockedApprovalExceptionChanges(defs, { items: [catalogItem('e1', 'R', 'tgd', false)] })).toHaveLength(1);
    expect(findBlockedApprovalExceptionChanges(defs, { items: [catalogItem('e1', 'R', 'tgd', true)] })).toEqual([]);
  });

  it('có danh mục hiện tại: tham chiếu hỏng sẵn có (mã không tồn tại hoặc đã tắt từ trước) không chặn', () => {
    const defs = [definition('Nháp lỗi', 'draft', ['khong-co', 'e2'])];
    const current = { items: [catalogItem('e1', 'R', 'tgd', true), catalogItem('e2', 'R', 'tgd', false)] };
    // Tắt e1 không bị kẹt bởi tham chiếu hỏng sẵn có của bản nháp.
    expect(findBlockedApprovalExceptionChanges(defs, { items: [catalogItem('e1', 'R', 'tgd', false)] }, current)).toEqual([]);
  });

  it('có danh mục hiện tại: ngoại lệ đang bật được dùng mà bị tắt hoặc xoá vẫn bị chặn', () => {
    const defs = [definition('Mua hàng', 'published', ['e1'])];
    const current = { items: [catalogItem('e1', 'R', 'tgd', true)] };
    expect(findBlockedApprovalExceptionChanges(defs, { items: [catalogItem('e1', 'R', 'tgd', false)] }, current)).toHaveLength(1);
    expect(findBlockedApprovalExceptionChanges(defs, { items: [] }, current)).toHaveLength(1);
  });

  it('quy trình đã lưu trữ hoặc đã xoá không tính', () => {
    const defs = [
      definition('Cũ', 'archived', ['e1']),
      definition('Đã xoá', 'published', ['e1'], '2026-01-01T00:00:00.000Z'),
    ];
    expect(findBlockedApprovalExceptionChanges(defs, { items: [] })).toEqual([]);
  });
});
