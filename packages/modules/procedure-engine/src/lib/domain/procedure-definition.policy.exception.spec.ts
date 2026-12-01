import type {
  ProcedureApprovalExceptionCatalog,
  ProcedureDefinition,
  ProcedureRaciRole,
} from '@enterprise-platform/contracts-procedure-engine';
import { inspectDefinitionForPublish, validateDefinitionForPublish } from './procedure-definition.policy.js';

const catalog: ProcedureApprovalExceptionCatalog = {
  items: [
    {
      id: 'exc-1',
      name: 'Ngoại lệ 1',
      role: 'R',
      subject: { subjectType: 'position', subjectId: 'tgd', subjectLabel: 'Tổng Giám đốc' },
      isActive: true,
      sortOrder: 1,
    },
  ],
};

const assignment = (id: string, role: ProcedureRaciRole, subjectId: string) => ({
  id,
  role,
  subjectType: 'position' as const,
  subjectId,
  subjectLabel: subjectId,
});

function definitionWith(exceptionIds: string[] | undefined, withApprover = true): ProcedureDefinition {
  return {
    id: 'def-1',
    code: 'PR',
    name: 'Quy trình',
    kind: 'process',
    category: 'finance',
    status: 'draft',
    versionNumber: 0,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    steps: [
      { id: 's-1', key: 'B1', order: 1, name: 'Nộp', assignments: [assignment('a-0', 'S', 'nhan-vien')] },
      {
        id: 's-2',
        key: 'B2',
        order: 2,
        name: 'Duyệt',
        assignments: [assignment('a-1', 'R', 'tgd'), ...(withApprover ? [assignment('a-2', 'A', 'ke-toan')] : [])],
        ...(exceptionIds ? { exceptionApproval: { enabled: true, exceptionIds } } : {}),
      },
    ],
  };
}

describe('validateDefinitionForPublish với duyệt ngoại lệ', () => {
  it('bước không bật ngoại lệ: công bố như trước, kể cả khi không truyền danh mục', () => {
    expect(() => validateDefinitionForPublish(definitionWith(undefined))).not.toThrow();
  });

  it('bật mà chưa chọn: ném lỗi tiếng Việt', () => {
    expect(() => validateDefinitionForPublish(definitionWith([]), catalog)).toThrow('chưa chọn ngoại lệ nào');
  });

  it('ngoại lệ không có trong danh mục hoặc đã tắt: ném lỗi', () => {
    expect(() => validateDefinitionForPublish(definitionWith(['khong-co']), catalog)).toThrow('không còn trong danh mục');
    const off = { items: [{ ...(catalog.items[0] as (typeof catalog.items)[number]), isActive: false }] };
    expect(() => validateDefinitionForPublish(definitionWith(['exc-1']), off)).toThrow('đã tắt');
  });

  it('không truyền danh mục thì bước bật bị chặn (an toàn)', () => {
    expect(() => validateDefinitionForPublish(definitionWith(['exc-1']))).toThrow();
  });

  it('ngoại lệ hợp lệ: công bố được', () => {
    expect(() => validateDefinitionForPublish(definitionWith(['exc-1']), catalog)).not.toThrow();
  });
});

describe('inspectDefinitionForPublish với duyệt ngoại lệ', () => {
  it('lỗi và cảnh báo không bị trùng, lỗi ngoại lệ chỉ xuất hiện một lần', () => {
    const report = inspectDefinitionForPublish(definitionWith([]), catalog);
    expect(report.errors.filter((item) => item.message.includes('chưa chọn ngoại lệ nào'))).toHaveLength(1);
  });

  it('làm bước hết pha: chỉ cảnh báo', () => {
    const report = inspectDefinitionForPublish(definitionWith(['exc-1'], false), catalog);
    expect(report.errors).toEqual([]);
    expect(report.warnings.some((item) => item.message.includes('bỏ hết pha'))).toBe(true);
  });

  it('khớp nhưng còn pha khác: không có lỗi hay cảnh báo ngoại lệ', () => {
    const report = inspectDefinitionForPublish(definitionWith(['exc-1']), catalog);
    expect(report.errors).toEqual([]);
    expect(report.warnings.filter((item) => item.message.includes('ngoại lệ'))).toEqual([]);
  });
});
