import { CONNECT_DEFAULT_ACCOUNT_TERMS } from '@enterprise-platform/contracts-connect';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { TermsGate } from './customer-account';
import { ReasonDialog } from './moderation';
import { TermsBody } from './terms-body';

jest.mock('./account-settings-api', () => ({ accountApi: { acceptTerms: jest.fn(() => Promise.resolve({})) }, companySettingsApi: {} }));
const { accountApi } = require('./account-settings-api') as { accountApi: Record<string, jest.Mock> };

const TERMS = { version: '2026-12-25', title: CONNECT_DEFAULT_ACCOUNT_TERMS.title, body: CONNECT_DEFAULT_ACCOUNT_TERMS.body, acceptedVersion: '2026-12-23', acceptedAt: null };

describe('Thoả thuận theo Luật BVDLCN 2025 (cổng khách)', () => {
  it('nội dung mặc định hiện thành mục có tiêu đề + gạch đầu dòng; không lộ chữ "nháp"', () => {
    render(<TermsBody body={CONNECT_DEFAULT_ACCOUNT_TERMS.body} />);
    for (const heading of ['2. Dữ liệu được thu thập', '4. Nơi lưu và thời gian lưu', '6. Quyền của bạn', '8. Liên hệ']) expect(screen.getByRole('heading', { name: heading })).toBeTruthy();
    expect(screen.getByText('Dữ liệu được lưu trên máy chủ đặt tại Việt Nam.')).toBeTruthy();
    expect(document.body.textContent?.toLowerCase()).not.toContain('nháp');
  });

  it('màn chặn: "Đồng ý" lưu đúng phiên bản rồi vào; "Không đồng ý" thì đăng xuất', async () => {
    const onAccepted = jest.fn();
    const onDecline = jest.fn();
    render(<TermsGate terms={TERMS} onAccepted={onAccepted} onDecline={onDecline} />);
    expect(screen.getByText('Phiên bản 2026-12-25')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Đồng ý' }));
    await waitFor(() => expect(onAccepted).toHaveBeenCalled());
    expect(accountApi.acceptTerms).toHaveBeenCalledWith('2026-12-25');
    fireEvent.click(screen.getByRole('button', { name: 'Không đồng ý' }));
    expect(onDecline).toHaveBeenCalled();
  });

  it('đồng ý lỗi (thoả thuận vừa đổi): báo lỗi, không vào', async () => {
    accountApi.acceptTerms.mockRejectedValueOnce(new Error('Thoả thuận ứng dụng đã được cập nhật.'));
    const onAccepted = jest.fn();
    render(<TermsGate terms={TERMS} onAccepted={onAccepted} onDecline={jest.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Đồng ý' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(onAccepted).not.toHaveBeenCalled();
  });
});

describe('Hộp lý do kiểm duyệt', () => {
  it('lý do bắt buộc; gửi lý do đã làm gọn; lỗi máy chủ hiện trong hộp', async () => {
    const onSubmit = jest.fn((_reason: string) => Promise.reject(new Error('Bạn chưa được cấp quyền này.')));
    render(<ReasonDialog title="Gỡ tin" confirm="Gỡ tin" danger onSubmit={onSubmit} onClose={jest.fn()} />);
    const dialog = screen.getByRole('dialog', { name: 'Gỡ tin' });
    const submit = within(dialog).getByRole('button', { name: 'Gỡ tin' }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Lý do' }), { target: { value: '  Quảng   cáo rác ' } });
    fireEvent.click(submit);
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith('Quảng cáo rác'));
    expect(await within(dialog).findByRole('alert')).toBeTruthy();
  });
});
