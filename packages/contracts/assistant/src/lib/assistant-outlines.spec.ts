import { assistantOutlineProblems, defineAssistantOutlines, type AssistantOutlineDefinition } from './assistant-outlines.js';

const base: AssistantOutlineDefinition = {
  key: 'workspace.project.outline',
  title: 'Đọc hợp đồng',
  permission: 'workspace.project.create',
  document: 'Hợp đồng kinh tế',
  downloads: ['/api/crm/v1/documents/{fileId}/download'],
  params: { groups: 'Danh mục nhóm' },
  fields: { name: { describe: 'Tên', type: 'text' }, group: { describe: 'Nhóm', type: 'choice', choices: 'groups' } },
  kinds: { phase: 'Giai đoạn', task: 'Công việc' },
  item: { title: { describe: 'Tên', type: 'text', required: true } },
  sections: { work: { describe: 'Thực hiện', kinds: ['phase', 'task'], group: 'phase' } },
  maxItems: 150,
};
const problems = (patch: Partial<Record<keyof AssistantOutlineDefinition, unknown>>) =>
  assistantOutlineProblems(defineAssistantOutlines('workspace', { x: { ...base, ...patch } as AssistantOutlineDefinition }));

describe('assistantOutlineProblems', () => {
  it('khai báo đúng thì không có lỗi', () => {
    expect(problems({})).toEqual([]);
    expect(problems({ verbatim: 'title', partChars: 3500, item: { ...base.item, group: { describe: 'Nhóm', type: 'choice', choices: 'groups' } } })).toEqual([]);
  });

  it.each([
    [{ key: 'workspace.project.extract' }, 'phải có dạng'],
    [{ key: 'crm.project.outline' }, 'phải bắt đầu bằng'],
    [{ document: ' ' }, 'thiếu document'],
    [{ warnings: '' }, 'warnings'],
    [{ maxItems: 201 }, 'maxItems'],
    [{ fields: {} }, 'fields phải có'],
    [{ fields: { a: { describe: 'x', type: 'choice' } } }, 'choices đi cùng'],
    [{ fields: { a: { describe: 'x', type: 'choice', choices: 'la' } } }, 'không có trong params'],
    [{ fields: { a: { describe: 'x', type: 'number' } } }, 'không hợp lệ'],
    [{ item: { title: { describe: 'x', type: 'text' } } }, 'required'],
    [{ item: { quote: { describe: 'x', type: 'text', required: true } } }, 'không đặt tên "quote"'],
    [{ kinds: { Phase: 'x', task: 'y' } }, 'camelCase'],
    [{ sections: { work: { describe: 'x', kinds: ['la'] } } }, 'không khai trong kinds'],
    [{ sections: { work: { describe: 'x', kinds: ['task'], group: 'phase' } } }, 'group'],
    [{ downloads: ['/api/crm/v1/internal/{fileId}'] }, 'downloads'],
    [{ downloads: ['/api/crm/v1/{id}/{fileId}'] }, 'downloads'],
    [{ downloads: ['/api/crm/v1/documents'] }, 'downloads'],
    [{ item: { ...base.item, a: { describe: 'x', type: 'choice', choices: 'la' } } }, 'không có trong params'],
    [{ verbatim: 'la' }, 'verbatim'],
    [{ partChars: 100 }, 'partChars'],
    [{ params: { 'Xin-chao': 'x', groups: 'y' } }, 'tham số'],
  ])('báo lỗi %j', (patch, message) => {
    expect(problems(patch).join('\n')).toContain(message);
  });
});
