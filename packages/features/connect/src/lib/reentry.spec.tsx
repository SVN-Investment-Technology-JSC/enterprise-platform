/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ConnectStaffCapabilities, StaffCustomer } from '@enterprise-platform/contracts-connect';
import { inviteSendStatus } from './quick-invite';
import { linkExpirySubtitle, qrFileName, ReentryDialog, ResendDialog } from './staff-contact';

jest.mock('qrcode', () => ({ __esModule: true, default: { toDataURL: () => Promise.resolve('data:image/png;base64,AA') } }));
jest.mock('@enterprise-platform/shared-ui', () => ({ SearchableSelect: () => null, toast: Object.assign(jest.fn(), { success: jest.fn(), error: jest.fn() }) }));
jest.mock('./connect-api', () => ({ staffApi: { reentryLink: jest.fn(), resendLink: jest.fn() } }));
const { staffApi } = require('./connect-api') as { staffApi: Record<string, jest.Mock> };

const caps = (over: Partial<ConnectStaffCapabilities> = {}) =>
  ({
    enabled: true, canChat: true, canView: true, canManage: false, canInvite: true, canManageGroups: false, canViewAll: false, canMessageAnyCustomer: false, canManageSharedInbox: false, canConfigure: false,
    canSendZalo: false, canCall: false, portalOrigin: 'https://connect.svndts.com', app: { name: 'SVN ERP', iosUrl: null, androidUrl: null, androidPackage: null }, tenantName: 'SAVINA', ...over,
  }) as ConnectStaffCapabilities;
const customer = { id: 'cus-1', displayName: 'Chú Bảy', phone: '+84903123218', status: 'active', verification: 'verified', pending: false } as StaffCustomer;
const zaloText = () => document.body.textContent?.match(/zalo/i) ?? null;

describe('"Cấp lại link vào" cho khách đã vào (mất phiên, đổi máy, mất link)', () => {
  beforeEach(() => jest.clearAllMocks());

  it('mở hộp là cấp link dùng 1 lần và hiện QR + link + [Sao chép link] [Tải mã QR]; link không hết hạn thì không có dòng hạn; không nhắc Zalo; chưa bật gửi tự động thì không có nút gửi', async () => {
    staffApi.reentryLink.mockResolvedValue({ code: 'abc', path: '/savina/moi/abc', shortCode: 'ABC-7K2Q', expiresAt: '2126-12-27T00:00:00.000Z', zalo: 'off' });
    render(<ReentryDialog customer={customer} caps={caps()} onClose={jest.fn()} />);
    expect(await screen.findByDisplayValue('connect.svndts.com/savina/moi/abc')).toBeTruthy();
    expect(screen.queryByText(/Hết hạn/)).toBeNull();
    expect(staffApi.reentryLink).toHaveBeenCalledWith('cus-1');
    expect(screen.getByRole('button', { name: /Sao chép link/ })).toBeTruthy();
    expect(screen.getByText('ABC-7K2Q')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sao chép mã' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Gửi tới số của khách/ })).toBeNull();
    expect(screen.queryByText(/quét bằng camera/)).toBeNull();
    expect(zaloText()).toBeNull();
  });

  it('nút "Tải mã QR": tải đúng ảnh QR đang vẽ, tên tệp có tên khách + mã mời', async () => {
    staffApi.reentryLink.mockResolvedValue({ code: 'abc', path: '/savina/moi/abc', shortCode: 'ABC-7K2Q', expiresAt: '', zalo: 'off' });
    const clicked: Array<{ href: string; download: string }> = [];
    const spy = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicked.push({ href: this.href, download: this.download });
    });
    try {
      render(<ReentryDialog customer={customer} caps={caps()} onClose={jest.fn()} />);
      const download = await screen.findByRole('button', { name: /Tải mã QR/ });
      await waitFor(() => expect((download as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(download);
      expect(clicked).toEqual([{ href: 'data:image/png;base64,AA', download: 'qr-chu-bay-abc-7k2q.png' }]);
    } finally {
      spy.mockRestore();
    }
  });

  it('qrFileName: bỏ dấu, chữ thường, nối bằng gạch; thiếu hết thì qr-moi.png', () => {
    expect(qrFileName('ANH THỌ KHÁCH DEMO', 'ABC-7K2Q')).toBe('qr-anh-tho-khach-demo-abc-7k2q.png');
    expect(qrFileName('Đặng Văn Đức', null)).toBe('qr-dang-van-duc.png');
    expect(qrFileName(null, undefined)).toBe('qr-moi.png');
  });

  it('Gửi lại link (khách chưa mở link): cùng bố cục; công ty đặt "Hạn link mời" 48 giờ thì phụ đề "Hết hạn sau 48 giờ"; không nút Zalo', async () => {
    staffApi.resendLink.mockResolvedValue({ path: '/savina/moi/xyz', shortCode: null, expiresAt: new Date(Date.now() + 48 * 3_600_000).toISOString() });
    render(<ResendDialog customer={customer} caps={caps()} onClose={jest.fn()} />);
    expect(await screen.findByDisplayValue('connect.svndts.com/savina/moi/xyz')).toBeTruthy();
    expect(screen.getByText('Hết hạn sau 48 giờ')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Tải mã QR/ })).toBeTruthy();
    expect(zaloText()).toBeNull();
  });

  it('công ty bật gửi tự động: nút "Gửi tới số của khách" cấp link mới và gửi đúng link đó (chữ trung tính)', async () => {
    staffApi.reentryLink.mockResolvedValueOnce({ code: 'abc', path: '/savina/moi/abc', expiresAt: '', zalo: 'off' }).mockResolvedValueOnce({ code: 'def', path: '/savina/moi/def', expiresAt: '', zalo: 'sent' });
    render(<ReentryDialog customer={customer} caps={caps({ canSendZalo: true })} onClose={jest.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: /Gửi tới số của khách/ }));
    await waitFor(() => expect(staffApi.reentryLink).toHaveBeenLastCalledWith('cus-1', true));
    expect(await screen.findByDisplayValue('connect.svndts.com/savina/moi/def')).toBeTruthy();
  });

  it('lỗi máy chủ (khách bị chặn, ngoài phạm vi) hiện ngay trong hộp', async () => {
    staffApi.reentryLink.mockRejectedValue(new Error('Khách đã bị chặn hoặc đã rời, không cấp lại link được.'));
    render(<ReentryDialog customer={customer} caps={caps()} onClose={jest.fn()} />);
    expect((await screen.findByRole('alert')).textContent).toMatch(/bị chặn/);
  });

  it('phụ đề hạn link: không hết hạn (mặc định) hoặc máy chủ cũ không trả hạn thì không có; có hạn thì 48 giờ / 7 ngày / 30 ngày; câu báo đã tự gửi viết trung tính', () => {
    const now = Date.parse('2026-12-24T00:00:00.000Z');
    const after = (hours: number) => new Date(now + hours * 3_600_000).toISOString();
    expect(linkExpirySubtitle(after(100 * 365 * 24), now)).toBeNull();
    expect(linkExpirySubtitle(undefined, now)).toBeNull();
    expect(linkExpirySubtitle(null, now)).toBeNull();
    expect(linkExpirySubtitle(after(48), now)).toBe('Hết hạn sau 48 giờ');
    expect(linkExpirySubtitle(after(168), now)).toBe('Hết hạn sau 7 ngày');
    expect(linkExpirySubtitle(after(720), now)).toBe('Hết hạn sau 30 ngày');
    expect(inviteSendStatus({ zalo: 'sent', outcome: 'created' }, '+84903123218')).toBe('Đã gửi lời mời tới 0903 123 218');
    expect(inviteSendStatus({ zalo: 'failed', outcome: 'created' }, null)).toBe('Chưa tự gửi được, hãy sao chép link');
    expect(inviteSendStatus({ zalo: 'off', outcome: 'created' }, null)).toBeNull();
  });
});
