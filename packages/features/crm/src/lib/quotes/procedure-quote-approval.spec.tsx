/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ProcedureQuoteApproval } from './procedure-quote-approval';

jest.mock('../sales.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));
jest.mock('../ui/approval.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));
const mockToast = { success: jest.fn(), error: jest.fn() };
jest.mock('@enterprise-platform/shared-ui', () => ({ toast: { success: (text: string) => mockToast.success(text) } }));
// Chỉ lấy khối duyệt: cả thư mục `ui` kéo theo antd không cần cho spec này.
jest.mock('../ui', () => jest.requireActual('../ui/approval'));
const mockOptions = jest.fn();
const mockDecide = jest.fn();
jest.mock('../crm-api', () => ({
  getProcedureDecisionOptions: (...args: unknown[]) => mockOptions(...args),
  decideProcedure: (...args: unknown[]) => mockDecide(...args),
}));

const allowed = { canApprove: true, canReject: true, stepId: 'step-1', roleStage: 'A', blocker: null };
const onDecided = jest.fn();
const onStale = jest.fn();
const show = (hideProcedureLink?: boolean) =>
  render(
    <ProcedureQuoteApproval
      hideProcedureLink={hideProcedureLink}
      instanceId="inst-1"
      procedureHref="/modules/procedure#workspace/inst-1"
      subject="Báo giá phiên bản 1"
      approveLabel="Duyệt báo giá"
      rejectLabel="Từ chối duyệt"
      onDecided={onDecided}
      onStale={onStale}
    />,
  );
const link = () => screen.getByRole('link', { name: /Duyệt trên Quy trình/ });

beforeEach(() => {
  jest.clearAllMocks();
  mockOptions.mockResolvedValue(allowed);
  mockDecide.mockResolvedValue({ status: 'completed', currentStepId: null, currentRoleStage: null });
});

/** Đồng ý ở hộp xác nhận vừa mở. */
const agree = () => fireEvent.click(screen.getByRole('button', { name: /^Đồng ý/ }));

describe('Duyệt tại chỗ báo giá đang ở Quy trình', () => {
  it('được phép thì có ô ý kiến và hai nút, vẫn giữ liên kết Quy trình', async () => {
    show();
    fireEvent.change(await screen.findByRole('textbox', { name: 'Ý kiến duyệt' }), { target: { value: 'Đồng ý' } });
    expect(link().getAttribute('href')).toBe('/modules/procedure#workspace/inst-1');
    expect(screen.getByRole('button', { name: /Từ chối duyệt/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Duyệt báo giá/ }));
    agree();
    await waitFor(() => expect(onDecided).toHaveBeenCalledWith(true));
    expect(mockDecide).toHaveBeenCalledWith('inst-1', {
      action: 'approve',
      comment: 'Đồng ý',
      expectedStepId: 'step-1',
      expectedRoleStage: 'A',
      idempotencyKey: expect.any(String),
    });
    expect(mockToast.success).toHaveBeenCalledWith('Đã duyệt báo giá.');
  });

  it('ẩn liên kết phụ khi duyệt được tại đây; bị vướng thì liên kết vẫn hiện', async () => {
    const view = show(true);
    expect(await screen.findByRole('textbox', { name: 'Ý kiến duyệt' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Duyệt trên Quy trình/ })).toBeNull();
    view.unmount();

    mockOptions.mockResolvedValue({ canApprove: false, canReject: false, stepId: 'step-1', roleStage: 'R', blocker: 'Cần nhập thêm ở Quy trình.' });
    show(true);
    expect(await screen.findByText('Cần nhập thêm ở Quy trình.')).toBeTruthy();
    expect(link()).toBeTruthy();
  });

  it('bị vướng thì chỉ hiện lý do và liên kết', async () => {
    mockOptions.mockResolvedValue({ canApprove: false, canReject: false, stepId: 'step-1', roleStage: 'R', blocker: 'Cần nhập thêm ở Quy trình.' });
    show();
    expect(await screen.findByText('Cần nhập thêm ở Quy trình.')).toBeTruthy();
    expect(link()).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('không hỏi được Quy trình thì vẫn còn liên kết', async () => {
    mockOptions.mockRejectedValue({ statusCode: 503 });
    show();
    await waitFor(() => expect(mockOptions).toHaveBeenCalled());
    expect(link()).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('gửi lỗi thì giữ ý kiến, hiện lỗi và bấm lại dùng cùng khoá', async () => {
    mockDecide.mockRejectedValueOnce({ statusCode: 503, message: 'Quy trình đang không khả dụng.' });
    show();
    fireEvent.change(await screen.findByRole('textbox'), { target: { value: 'Giá thấp' } });
    fireEvent.click(screen.getByRole('button', { name: /Từ chối duyệt/ }));
    agree();
    expect((await screen.findByRole('alert')).textContent).toBe('Quy trình đang không khả dụng.');
    // Hộp còn mở, ý kiến không mất.
    expect((screen.getByRole('textbox', { name: 'Ý kiến duyệt' }) as HTMLTextAreaElement).value).toBe('Giá thấp');
    agree();
    await waitFor(() => expect(onDecided).toHaveBeenCalled());
    expect(mockDecide.mock.calls[1][1].idempotencyKey).toBe(mockDecide.mock.calls[0][1].idempotencyKey);
    expect(onStale).not.toHaveBeenCalled();
  });

  it('bước hoặc vai đổi trong lúc hộp đang mở thì không duyệt bước khác, bắt xác nhận lại', async () => {
    mockDecide.mockRejectedValueOnce({ statusCode: 409, message: 'Hồ sơ đã chuyển bước.' });
    show();
    fireEvent.click(await screen.findByRole('button', { name: /Duyệt báo giá/ }));
    expect(mockDecide).not.toHaveBeenCalled();
    mockOptions.mockResolvedValue({ ...allowed, stepId: 'step-2' });
    agree();
    await waitFor(() => expect(mockOptions).toHaveBeenCalledTimes(2));
    expect((await screen.findByRole('alert')).textContent).toBe('Hồ sơ đã chuyển bước.');
    agree();
    expect(await screen.findByText(/Việc cần duyệt đã thay đổi/)).toBeTruthy();
    expect(mockDecide).toHaveBeenCalledTimes(1);

    // Đóng rồi bấm lại: quyết đúng bước mới.
    fireEvent.click(screen.getByRole('button', { name: 'Xem lại' }));
    fireEvent.click(screen.getByRole('button', { name: /Duyệt báo giá/ }));
    agree();
    await waitFor(() => expect(mockDecide).toHaveBeenCalledTimes(2));
    expect(mockDecide.mock.calls[1][1].expectedStepId).toBe('step-2');
  });

  it('hồ sơ đã chuyển bước (409) thì hỏi lại và tải lại dữ liệu', async () => {
    mockDecide.mockRejectedValue({ statusCode: 409, message: 'Hồ sơ đã chuyển bước.' });
    show();
    fireEvent.click(await screen.findByRole('button', { name: /Duyệt báo giá/ }));
    agree();
    await waitFor(() => expect(onStale).toHaveBeenCalled());
    expect(mockOptions).toHaveBeenCalledTimes(2);
  });
});
