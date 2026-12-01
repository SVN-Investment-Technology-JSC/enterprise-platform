/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react';
import type { ProcedureApprovalException } from '@enterprise-platform/contracts-procedure-engine';
import { ApprovalExceptionEditor } from './approval-exception-editor';

const item = (id: string, extra: Partial<ProcedureApprovalException> = {}): ProcedureApprovalException => ({
  id,
  name: `Ngoại lệ ${id}`,
  role: 'R',
  subject: { subjectType: 'position', subjectId: 'tgd', subjectLabel: 'Tổng Giám đốc' },
  isActive: true,
  sortOrder: 1,
  ...extra,
});

describe('ApprovalExceptionEditor', () => {
  it('danh mục rỗng hiện dòng trống và không dùng thẻ select gốc', () => {
    const { container } = render(<ApprovalExceptionEditor value={{ items: [] }} usedIds={new Set()} onChange={jest.fn()} />);
    expect(screen.getByText('Chưa có ngoại lệ nào.')).toBeTruthy();
    expect(container.querySelector('select')).toBeNull();
  });

  it('đổi tên và bật/tắt gọi onChange với bản sao đã đánh lại thứ tự', () => {
    const onChange = jest.fn();
    render(<ApprovalExceptionEditor value={{ items: [item('a'), item('b')] }} usedIds={new Set()} onChange={onChange} />);
    fireEvent.change(screen.getByLabelText('Tên ngoại lệ Ngoại lệ a'), { target: { value: 'Tên mới' } });
    expect(onChange).toHaveBeenLastCalledWith({
      items: [expect.objectContaining({ id: 'a', name: 'Tên mới', sortOrder: 1 }), expect.objectContaining({ id: 'b', sortOrder: 2 })],
    });
    fireEvent.click(screen.getAllByRole('checkbox')[0] as HTMLInputElement);
    expect(onChange).toHaveBeenLastCalledWith({
      items: [expect.objectContaining({ id: 'a', isActive: false }), expect.objectContaining({ id: 'b' })],
    });
  });

  it('sắp xếp bằng nút Lên và Xuống', () => {
    const onChange = jest.fn();
    render(<ApprovalExceptionEditor value={{ items: [item('a'), item('b')] }} usedIds={new Set()} onChange={onChange} />);
    expect((screen.getByLabelText('Đưa ngoại lệ Ngoại lệ a lên trên') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByLabelText('Đưa ngoại lệ Ngoại lệ a xuống dưới'));
    expect(onChange).toHaveBeenLastCalledWith({
      items: [expect.objectContaining({ id: 'b', sortOrder: 1 }), expect.objectContaining({ id: 'a', sortOrder: 2 })],
    });
  });

  it('ngoại lệ đang được quy trình dùng: có nhãn, không xoá và không tắt được', () => {
    render(<ApprovalExceptionEditor value={{ items: [item('a'), item('b')] }} usedIds={new Set(['a'])} onChange={jest.fn()} />);
    expect(screen.getAllByText('Đang được dùng')).toHaveLength(1);
    expect((screen.getAllByRole('checkbox')[0] as HTMLInputElement).disabled).toBe(true);
    expect((screen.getAllByRole('checkbox')[1] as HTMLInputElement).disabled).toBe(false);
  });

  it('chỉ xem khi không có quyền sửa: mọi điều khiển bị vô hiệu hoá', () => {
    render(<ApprovalExceptionEditor value={{ items: [item('a')] }} usedIds={new Set()} disabled onChange={jest.fn()} />);
    expect((screen.getByRole('button', { name: '+ Thêm ngoại lệ' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByLabelText('Tên ngoại lệ Ngoại lệ a') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole('checkbox') as HTMLInputElement).disabled).toBe(true);
  });
});
