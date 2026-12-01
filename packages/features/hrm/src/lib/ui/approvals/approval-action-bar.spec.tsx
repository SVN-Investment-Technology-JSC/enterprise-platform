/** @jest-environment jsdom */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { ApprovalActionBar, type ApprovalActionBarProps } from './approval-action-bar';

function setup(overrides: Partial<ApprovalActionBarProps> = {}) {
  const props: ApprovalActionBarProps = {
    rowKey: 'OT:1',
    busy: false,
    canRevise: true,
    onApprove: jest.fn(async () => undefined),
    onReject: jest.fn(),
    onRevise: jest.fn(),
    ...overrides,
  };
  render(<ApprovalActionBar {...props} />);
  return props;
}

const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;

describe('Thanh thao tác dính đáy của đơn chờ duyệt: Từ chối / Chỉnh sửa / Duyệt', () => {
  it('chỉ có ba nút, không có Trả lại và không còn chữ "Phê duyệt" dài', () => {
    setup();
    expect(button('Từ chối')).toBeTruthy();
    expect(button('Chỉnh sửa')).toBeTruthy();
    expect(button('Duyệt')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Trả lại/ })).toBeNull();
  });

  it('ô ý kiến thu gọn: chỉ có nút "Thêm ý kiến", bấm mới mở ô nhập', () => {
    setup();
    expect(screen.queryByLabelText('Ý kiến xử lý')).toBeNull();
    fireEvent.click(button('Thêm ý kiến'));
    expect(screen.getByLabelText('Ý kiến xử lý')).toBeTruthy();
  });

  it('Từ chối chuyển ý kiến đang gõ sang hộp thoại từ chối (nơi bắt buộc nhập lý do)', () => {
    const props = setup();
    fireEvent.click(button('Từ chối'));
    expect(props.onReject).toHaveBeenLastCalledWith('');
    fireEvent.click(button('Thêm ý kiến'));
    fireEvent.change(screen.getByLabelText('Ý kiến xử lý'), { target: { value: ' Không phù hợp ' } });
    fireEvent.click(button('Từ chối'));
    expect(props.onReject).toHaveBeenLastCalledWith('Không phù hợp');
  });

  it('Duyệt cần xác nhận rồi gửi kèm ý kiến; không cần ý kiến', async () => {
    const props = setup();
    fireEvent.click(button('Duyệt'));
    expect(screen.getByText('Duyệt đơn này?')).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: 'Duyệt' }).pop() as HTMLElement);
    });
    expect(props.onApprove).toHaveBeenCalledWith('');
  });

  it('Chỉnh sửa mở hộp thoại sửa', () => {
    const props = setup();
    fireEvent.click(button('Chỉnh sửa'));
    expect(props.onRevise).toHaveBeenCalledTimes(1);
  });

  it('loại đơn không sửa được: nút Chỉnh sửa bị khoá; đang xử lý thì khoá cả ba nút', () => {
    setup({ canRevise: false, busy: true });
    expect(button('Chỉnh sửa').disabled).toBe(true);
    expect(button('Từ chối').disabled).toBe(true);
    expect(button('Duyệt').disabled).toBe(true);
  });
});
