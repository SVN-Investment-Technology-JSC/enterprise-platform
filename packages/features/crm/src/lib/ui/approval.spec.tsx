/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ApprovalPanel, type ApprovalPanelProps } from './approval';

jest.mock('../sales.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));
jest.mock('./approval.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));

const onApprove = jest.fn();
const onReject = jest.fn();
const panel = (patch: Partial<ApprovalPanelProps> = {}) => (
  <ApprovalPanel
    subject="Báo giá BG-0012 v2"
    state="pending"
    canDecide
    facts={[{ label: 'Tổng tiền', value: '10.000.000' }]}
    onApprove={onApprove}
    onReject={onReject}
    {...patch}
  />
);
const comment = () => screen.getByRole('textbox', { name: 'Ý kiến duyệt' }) as HTMLTextAreaElement;
const type = (value: string) => fireEvent.change(comment(), { target: { value } });
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

beforeEach(() => jest.resetAllMocks());

describe('ApprovalPanel: hai bước', () => {
  it('bấm Duyệt chỉ mở hộp nêu việc, số liệu và ý kiến; đồng ý mới gọi đúng một lần', async () => {
    render(panel());
    type('Giá tốt');
    click('Duyệt');
    const dialog = screen.getByRole('dialog', { name: 'Xác nhận duyệt?' });
    expect(dialog.textContent).toContain('Báo giá BG-0012 v2');
    expect(dialog.textContent).toContain('10.000.000');
    expect(dialog.textContent).toContain('Giá tốt');
    expect(onApprove).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Đồng ý duyệt' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(onApprove).toHaveBeenCalledTimes(1);
    expect(onApprove).toHaveBeenCalledWith('Giá tốt');
    expect(comment().value).toBe('');
  });

  it('huỷ ở hộp thì không gọi, ý kiến còn nguyên', () => {
    render(panel());
    type('Thiếu chi phí');
    click('Từ chối');
    click('Xem lại');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(onReject).not.toHaveBeenCalled();
    expect(comment().value).toBe('Thiếu chi phí');
  });

  it('từ chối không ghi lý do thì không mở hộp', () => {
    render(panel());
    click('Từ chối');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain('lý do');
  });

  it('lỗi thì hộp còn mở với câu lỗi, ý kiến không mất', async () => {
    onReject.mockRejectedValue(new Error('Đơn đã được duyệt trước đó.'));
    render(panel());
    type('Nợ quá hạn');
    click('Từ chối');
    click('Đồng ý từ chối');
    const dialog = screen.getByRole('dialog');
    expect((await within(dialog).findByRole('alert')).textContent).toBe('Đơn đã được duyệt trước đó.');
    expect(comment().value).toBe('Nợ quá hạn');
  });

  it('việc cần quyết đổi trong lúc hộp mở thì không gửi', async () => {
    const view = render(panel({ decisionKey: 'step-1' }));
    click('Duyệt');
    view.rerender(panel({ decisionKey: 'step-2' }));
    click('Đồng ý duyệt');
    expect(await screen.findByText(/Việc cần duyệt đã thay đổi/)).toBeTruthy();
    expect(onApprove).not.toHaveBeenCalled();
  });
});
