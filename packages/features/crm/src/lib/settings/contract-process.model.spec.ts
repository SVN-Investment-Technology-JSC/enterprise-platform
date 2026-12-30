import { blankStep, moveStep, sampleStep, stepError, stepSummary } from './contract-process.model';

describe('contract-process.model', () => {
  it('bước mới không chặn; mẫu gợi ý cần tài liệu, ghi chú và chặn trình duyệt', () => {
    expect(blankStep()).toMatchObject({ gate: 'NONE', active: true, assignees: [] });
    expect(sampleStep()).toMatchObject({ name: 'Thống nhất hợp đồng mẫu', gate: 'SUBMIT', requireDocument: true, requireNote: true });
    expect(blankStep().id.length).toBeLessThanOrEqual(40);
  });

  it('phải có tên; đổi thứ tự không vượt đầu, cuối', () => {
    expect(stepError(blankStep())).toBe('Vui lòng nhập tên bước.');
    const steps = [{ ...blankStep(), id: 'a' }, { ...blankStep(), id: 'b' }];
    expect(moveStep(steps, 'b', -1).map((step) => step.id)).toEqual(['b', 'a']);
    expect(moveStep(steps, 'a', -1)).toBe(steps);
  });

  it('tóm tắt ghi loại tài liệu và người làm', () => {
    const summary = stepSummary({ ...sampleStep(), documentTypeId: 't1' }, [{ id: 't1', name: 'Hợp đồng mẫu' }]);
    expect(summary).toContain('Cần tài liệu loại Hợp đồng mẫu');
    expect(summary).toContain('Người có quyền sửa hợp đồng');
  });
});
