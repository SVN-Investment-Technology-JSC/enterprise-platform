/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ConfirmDecision } from './confirm-decision';

jest.mock('../sales.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));

const onClose = jest.fn();
const show = (onConfirm: () => Promise<unknown> | unknown) =>
  render(
    <ConfirmDecision title="Trình duyệt báo giá?" confirmLabel="Trình duyệt" onClose={onClose} onConfirm={onConfirm}>
      <p>Tổng cộng 10.000.000</p>
    </ConfirmDecision>,
  );
const confirm = () => screen.getByRole('button', { name: 'Trình duyệt' }) as HTMLButtonElement;

beforeEach(() => jest.clearAllMocks());

describe('ConfirmDecision', () => {
  it('mở hộp chưa gửi gì; bấm Xem lại thì đóng, không gửi', () => {
    const onConfirm = jest.fn();
    show(onConfirm);
    expect(screen.getByRole('dialog', { name: 'Trình duyệt báo giá?' }).textContent).toContain('Tổng cộng 10.000.000');
    fireEvent.click(screen.getByRole('button', { name: 'Xem lại' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('đồng ý thì gửi đúng một lần (đang gửi thì khoá nút) rồi đóng', async () => {
    let done!: () => void;
    const onConfirm = jest.fn(() => new Promise<void>((resolve) => (done = resolve)));
    show(onConfirm);
    fireEvent.click(confirm());
    const sending = screen.getByRole('button', { name: 'Đang gửi…' }) as HTMLButtonElement;
    expect(sending.disabled).toBe(true);
    fireEvent.click(sending);
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    done();
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('lỗi thì hộp còn mở, hiện câu lỗi và gửi lại được', async () => {
    const onConfirm = jest.fn().mockRejectedValueOnce(new Error('Báo giá đã đổi, tải lại trang.')).mockResolvedValue(undefined);
    show(onConfirm);
    fireEvent.click(confirm());
    expect((await screen.findByRole('alert')).textContent).toBe('Báo giá đã đổi, tải lại trang.');
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(confirm());
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(onConfirm).toHaveBeenCalledTimes(2);
  });
});
