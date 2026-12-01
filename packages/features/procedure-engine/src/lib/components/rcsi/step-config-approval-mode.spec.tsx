/** @jest-environment jsdom */
import { fireEvent, render, screen, within } from '@testing-library/react';
import type { ProcedureDefinition, ProcedureStepDefinition } from '@enterprise-platform/contracts-procedure-engine';
import { APPROVAL_MODE_OPTIONS, multiApproverSummary, StepConfigDialog } from './step-config-dialog';

function step(assignments: ProcedureStepDefinition['assignments'], extra: Partial<ProcedureStepDefinition> = {}): ProcedureStepDefinition {
  return { id: 'st-2', key: 'A', order: 2, name: 'Phê duyệt', assignments, ...extra };
}

const twoApprovers: ProcedureStepDefinition['assignments'] = [
  { id: 'a1', role: 'A', subjectType: 'user', subjectId: 'u1', subjectLabel: 'Nguyễn A' },
  { id: 'a2', role: 'A', subjectType: 'user', subjectId: 'u2', subjectLabel: 'Trần B' },
];

function renderDialog(target: ProcedureStepDefinition, onSave = jest.fn()) {
  const definition = {
    id: 'def-1',
    code: 'QT',
    name: 'Quy trình',
    kind: 'process',
    status: 'draft',
    versionNumber: 0,
    steps: [target],
    createdAt: '',
    updatedAt: '',
  } as unknown as ProcedureDefinition;
  render(
    <StepConfigDialog
      definition={definition}
      step={target}
      linkTargets={[]}
      readOnly={false}
      onClose={jest.fn()}
      onSave={onSave}
      onOpenAttributes={jest.fn()}
    />,
  );
  return onSave;
}

describe('Cấu hình bước: cách duyệt khi có nhiều người', () => {
  it('đếm người duyệt theo vai R/C/A', () => {
    expect(multiApproverSummary(twoApprovers)).toBe('2 người phê duyệt (A)');
    expect(multiApproverSummary([twoApprovers[0] as ProcedureStepDefinition['assignments'][number]])).toBe('');
    expect(APPROVAL_MODE_OPTIONS.map((option) => option.label)).toEqual([
      'Một trong số những người duyệt duyệt là đủ',
      'Tất cả người duyệt phải duyệt',
    ]);
  });

  it('bước chỉ có một người duyệt thì không hiện lựa chọn', () => {
    renderDialog(step([twoApprovers[0] as ProcedureStepDefinition['assignments'][number]]));
    expect(screen.queryByTestId('approval-mode-field')).toBeNull();
  });

  it('bước 2 người duyệt: mặc định "một người là đủ", chọn "tất cả" rồi lưu', () => {
    const onSave = renderDialog(step(twoApprovers));
    const field = screen.getByTestId('approval-mode-field');
    expect(field.textContent).toContain('2 người phê duyệt (A)');
    const input = within(field).getByRole('textbox') as HTMLInputElement;
    expect(input.value).toBe('Một trong số những người duyệt duyệt là đủ');
    fireEvent.click(input);
    fireEvent.click(screen.getByRole('option', { name: /Tất cả người duyệt phải duyệt/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Lưu cấu hình' }));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ approvalMode: 'all' }));
  });

  it('không đổi gì thì định nghĩa cũ vẫn không có trường cách duyệt (giữ mặc định)', () => {
    const onSave = renderDialog(step(twoApprovers));
    fireEvent.click(screen.getByRole('button', { name: 'Lưu cấu hình' }));
    expect(onSave.mock.calls[0][0].approvalMode).toBeUndefined();
  });
});
