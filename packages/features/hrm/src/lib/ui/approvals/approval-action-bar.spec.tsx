/** @jest-environment jsdom */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { ApprovalActionBar, type ApprovalActionBarProps } from './approval-action-bar';

function setup(overrides: Partial<ApprovalActionBarProps> = {}) {
  const props: ApprovalActionBarProps = {
    rowKey: 'OT:1',
    busy: false,
    canRevise: true,
    onApprove: jest.fn(async () => undefined),
    onReject: jest.fn(async () => undefined),
    onRevise: jest.fn(),
    ...overrides,
  };
  render(<ApprovalActionBar {...props} />);
  return props;
}

const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;

describe('Chi tiết đơn chờ duyệt của người duyệt: Từ chối / Chỉnh sửa / Phê duyệt', () => {
  it('chỉ có ba nút, không có Trả lại', () => {
    setup();
    expect(button('Từ chối')).toBeTruthy();
    expect(button('Chỉnh sửa')).toBeTruthy();
    expect(button('Phê duyệt')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Trả lại/ })).toBeNull();
  });

  it('Từ chối cần lý do và nói rõ là kết thúc đơn; Phê duyệt không cần ý kiến', async () => {
    const props = setup();
    expect(button('Từ chối').disabled).toBe(true);
    expect(button('Phê duyệt').disabled).toBe(false);
    fireEvent.change(screen.getByLabelText('Ý kiến xử lý'), { target: { value: 'Không phù hợp' } });
    fireEvent.click(button('Từ chối'));
    expect(screen.getByText(/Từ chối sẽ kết thúc đơn, người nộp phải tạo đơn mới/)).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: 'Từ chối' }).pop() as HTMLElement);
    });
    expect(props.onReject).toHaveBeenCalledWith('Không phù hợp');
  });

  it('Chỉnh sửa mở hộp thoại sửa', () => {
    const props = setup();
    fireEvent.click(button('Chỉnh sửa'));
    expect(props.onRevise).toHaveBeenCalledTimes(1);
  });

  it('loại đơn không sửa được: nút Chỉnh sửa bị khoá', () => {
    setup({ canRevise: false });
    expect(button('Chỉnh sửa').disabled).toBe(true);
  });
});
