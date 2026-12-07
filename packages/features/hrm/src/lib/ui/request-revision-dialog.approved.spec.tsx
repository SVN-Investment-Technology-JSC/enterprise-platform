/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { RequestRevisionDialog } from './request-revision-dialog';

jest.mock('../hrm-api', () => ({ hrmFetch: jest.fn(async () => ({ data: [] })) }));
jest.mock('./request-reason-fields', () => ({ useRequestReasonCatalog: () => ({ choices: [], loading: false }) }));

const trip = {
  fromAt: '2027-01-19T08:00',
  toAt: '2027-01-19T17:00',
  destination: 'Hà Nội',
  reasonId: 'reason-1',
  description: '',
};

const advance = { approvedAmount: 3000000, requestedAmount: 5000000, reason: 'Việc gia đình' };

function open(props: Partial<React.ComponentProps<typeof RequestRevisionDialog>> = {}) {
  const onSubmit = jest.fn(async () => undefined);
  const onPreview = jest.fn(async () => [
    {
      requestId: 'r1',
      changes: [{ field: 'destination', label: 'Nơi công tác', before: 'Hà Nội', after: 'Đà Nẵng' }],
      consequences: [{ code: 'TRIP_DAYS' as const, label: 'Số ngày công tác', detail: 'Số ngày công tác: 1 → 3' }],
    },
  ]);
  render(
    <RequestRevisionDialog
      open
      onOpenChange={() => undefined}
      mode="approved"
      kind="BUSINESS_TRIP"
      raw={trip}
      title="Đơn công tác"
      onSubmit={onSubmit}
      onPreview={onPreview}
      {...props}
    />,
  );
  return { onSubmit, onPreview };
}

describe('hộp chỉnh sửa đơn đã duyệt', () => {
  it('bắt buộc nhập lý do chỉnh sửa trước khi lưu và trước khi xem hậu quả', async () => {
    const { onSubmit, onPreview } = open();
    fireEvent.change(screen.getByLabelText('Nơi công tác'), { target: { value: 'Đà Nẵng' } });
    fireEvent.click(screen.getByRole('button', { name: /Lưu chỉnh sửa/ }));
    expect((await screen.findByRole('alert')).textContent).toContain('Nhập lý do chỉnh sửa');
    fireEvent.click(screen.getByRole('button', { name: /Xem hậu quả/ }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Nhập lý do chỉnh sửa'));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onPreview).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Lý do chỉnh sửa'), { target: { value: 'ab' } });
    fireEvent.click(screen.getByRole('button', { name: /Lưu chỉnh sửa/ }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('ít nhất 5 ký tự'));
  });

  it('không có thay đổi thì báo lỗi, không gọi máy chủ', async () => {
    const { onSubmit } = open();
    fireEvent.change(screen.getByLabelText('Lý do chỉnh sửa'), { target: { value: 'Không đổi gì cả' } });
    fireEvent.click(screen.getByRole('button', { name: /Lưu chỉnh sửa/ }));
    expect((await screen.findByRole('alert')).textContent).toContain('Chưa có thay đổi nào');
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('xem hậu quả hiện thay đổi và hậu quả dự kiến; lưu gửi đúng trường đã đổi kèm lý do', async () => {
    const { onSubmit, onPreview } = open();
    fireEvent.change(screen.getByLabelText('Nơi công tác'), { target: { value: 'Đà Nẵng' } });
    fireEvent.change(screen.getByLabelText('Lý do chỉnh sửa'), { target: { value: 'Lịch công tác thay đổi' } });
    fireEvent.click(screen.getByRole('button', { name: /Xem hậu quả/ }));
    const preview = await screen.findByTestId('post-approval-preview');
    expect(preview.textContent).toContain('Số ngày công tác: 1 → 3');
    expect(onPreview).toHaveBeenCalledWith({ destination: 'Đà Nẵng' }, 'Lịch công tác thay đổi');
    fireEvent.click(screen.getByRole('button', { name: /Lưu chỉnh sửa/ }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenCalledWith({ destination: 'Đà Nẵng' }, { approve: false, note: '', reason: 'Lịch công tác thay đổi' });
  });

  it('máy chủ không cho sửa (kỳ chốt, ngoài thẩm quyền): hiện lý do và khoá nút lưu', () => {
    open({ blockedReason: 'Kỳ công/lương tháng 02/2027 đã chốt, cần mở lại kỳ trước khi sửa.' });
    expect(screen.getByRole('alert').textContent).toContain('Kỳ công/lương tháng 02/2027 đã chốt');
    expect((screen.getByRole('button', { name: /Lưu chỉnh sửa/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('tạm ứng: nhập số tiền duyệt có dấu chấm nghìn, gửi số tiền mới', async () => {
    const { onSubmit } = open({ kind: 'ADVANCE', raw: advance, title: 'Đơn tạm ứng' });
    const input = screen.getByLabelText('Số tiền đã duyệt') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '4500000' } });
    expect(input.value).toBe((4500000).toLocaleString('vi-VN'));
    fireEvent.change(screen.getByLabelText('Lý do chỉnh sửa'), { target: { value: 'Duyệt tăng theo đề nghị' } });
    fireEvent.click(screen.getByRole('button', { name: /Lưu chỉnh sửa/ }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(onSubmit).toHaveBeenCalledWith({ approvedAmount: 4500000 }, { approve: false, note: '', reason: 'Duyệt tăng theo đề nghị' });
  });
});
