/** @jest-environment jsdom */
import type {
  ProcedureApprovalException,
  ProcedureDefinition,
  ProcedureStepDefinition,
} from '@enterprise-platform/contracts-procedure-engine';
import { fireEvent, render, screen } from '@testing-library/react';
import { StepConfigDialog } from './step-config-dialog';

const exception = (id: string, name: string): ProcedureApprovalException => ({
  id,
  name,
  role: 'R',
  subject: { subjectType: 'position', subjectId: 'tgd', subjectLabel: 'Tổng Giám đốc' },
  isActive: true,
  sortOrder: 1,
});

function stepWith(extra: Partial<ProcedureStepDefinition> = {}): ProcedureStepDefinition {
  return { id: 's-1', key: 'B1', order: 1, name: 'Duyệt', assignments: [], ...extra };
}

const definitionOf = (step: ProcedureStepDefinition) =>
  ({ id: 'd-1', code: 'PR', name: 'Quy trình', steps: [step], gateways: [] }) as unknown as ProcedureDefinition;

function renderDialog(step: ProcedureStepDefinition, onSave = jest.fn(), readOnly = false) {
  return render(
    <StepConfigDialog
      definition={definitionOf(step)}
      step={step}
      linkTargets={[]}
      exceptions={[exception('e1', 'Ngoại lệ 1'), exception('e2', 'Ngoại lệ 2')]}
      readOnly={readOnly}
      onClose={jest.fn()}
      onSave={onSave}
      onOpenAttributes={jest.fn()}
    />,
  );
}

describe('StepConfigDialog - duyệt ngoại lệ', () => {
  it('checkbox mặc định tắt, không hiện hộp chọn; Lưu không gửi exceptionApproval', () => {
    const onSave = jest.fn();
    renderDialog(stepWith(), onSave);
    expect((screen.getByLabelText('Sử dụng duyệt ngoại lệ') as HTMLInputElement).checked).toBe(false);
    expect(screen.queryByText('Thêm ngoại lệ')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Lưu cấu hình' }));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ exceptionApproval: undefined }));
  });

  it('bật thì hiện hộp chọn nhiều; tắt thì ẩn lại', () => {
    renderDialog(stepWith());
    const checkbox = screen.getByLabelText('Sử dụng duyệt ngoại lệ') as HTMLInputElement;
    fireEvent.click(checkbox);
    expect(screen.getByText('Thêm ngoại lệ')).toBeTruthy();
    expect(screen.getByText(/Chưa chọn ngoại lệ nào/)).toBeTruthy();
    fireEvent.click(checkbox);
    expect(screen.queryByText('Thêm ngoại lệ')).toBeNull();
  });

  it('hiện ngoại lệ đã chọn, bỏ chọn được và Lưu gửi đúng id', () => {
    const onSave = jest.fn();
    renderDialog(stepWith({ exceptionApproval: { enabled: true, exceptionIds: ['e1', 'e2'] } }), onSave);
    expect((screen.getByLabelText('Sử dụng duyệt ngoại lệ') as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText('Ngoại lệ 1 (R · Tổng Giám đốc)')).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: 'Bỏ chọn' })[0] as HTMLButtonElement);
    fireEvent.click(screen.getByRole('button', { name: 'Lưu cấu hình' }));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ exceptionApproval: { enabled: true, exceptionIds: ['e2'] } }));
  });

  it('ngoại lệ đã chọn nhưng không còn hoạt động hiện cảnh báo để bỏ chọn', () => {
    renderDialog(stepWith({ exceptionApproval: { enabled: true, exceptionIds: ['da-xoa'] } }));
    expect(screen.getByText('Ngoại lệ không còn hoạt động')).toBeTruthy();
  });

  it('chỉ xem: checkbox bị vô hiệu hoá và không có nút bỏ chọn', () => {
    renderDialog(stepWith({ exceptionApproval: { enabled: true, exceptionIds: ['e1'] } }), jest.fn(), true);
    expect((screen.getByLabelText('Sử dụng duyệt ngoại lệ') as HTMLInputElement).disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Bỏ chọn' })).toBeNull();
  });
});
