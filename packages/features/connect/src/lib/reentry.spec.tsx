/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ConnectStaffCapabilities, StaffCustomer } from '@enterprise-platform/contracts-connect';
import { quickInviteSubtitle } from './quick-invite';
import { ReentryDialog } from './staff-contact';

jest.mock('qrcode', () => ({ __esModule: true, default: { toDataURL: () => Promise.resolve('data:image/png;base64,AA') } }));
jest.mock('@enterprise-platform/shared-ui', () => ({ SearchableSelect: () => null, toast: Object.assign(jest.fn(), { success: jest.fn(), error: jest.fn() }) }));
jest.mock('./connect-api', () => ({ staffApi: { reentryLink: jest.fn() } }));
const { staffApi } = require('./connect-api') as { staffApi: Record<string, jest.Mock> };

const caps = (over: Partial<ConnectStaffCapabilities> = {}) =>
  ({
    enabled: true, canChat: true, canView: true, canManage: false, canInvite: true, canManageGroups: false, canViewAll: false, canMessageAnyCustomer: false, canManageSharedInbox: false, canConfigure: false,
    canSendZalo: false, canCall: false, portalOrigin: 'https://connect.svndts.com', app: { name: 'SVN ERP', iosUrl: null, androidUrl: null, androidPackage: null }, tenantName: 'SAVINA', ...over,
  }) as ConnectStaffCapabilities;
const customer = { id: 'cus-1', displayName: 'Chú Bảy', phone: '+84903123218', status: 'active', verification: 'verified', pending: false } as StaffCustomer;

describe('"Cấp lại link vào" cho khách đã vào (mất phiên, đổi máy, mất link)', () => {
  beforeEach(() => jest.clearAllMocks());

  it('mở hộp là cấp link dùng 1 lần (7 ngày) và hiện QR + link; chưa cấu hình Zalo OA thì không có nút gửi OA', async () => {
    staffApi.reentryLink.mockResolvedValue({ code: 'abc', path: '/savina/moi/abc', expiresAt: '2026-12-27T00:00:00.000Z', zalo: 'off' });
    render(<ReentryDialog customer={customer} caps={caps()} onClose={jest.fn()} />);
    expect(screen.getByText('Dùng 1 lần · 7 ngày · vào lại đúng tài khoản cũ')).toBeTruthy();
    expect(await screen.findByDisplayValue('connect.svndts.com/savina/moi/abc')).toBeTruthy();
    expect(staffApi.reentryLink).toHaveBeenCalledWith('cus-1');
    expect(screen.queryByRole('button', { name: /Zalo OA/ })).toBeNull();
  });

  it('Zalo OA đã cấu hình: nút gửi thẳng tới số của khách cấp link mới và gửi đúng link đó', async () => {
    staffApi.reentryLink.mockResolvedValueOnce({ code: 'abc', path: '/savina/moi/abc', expiresAt: '', zalo: 'off' }).mockResolvedValueOnce({ code: 'def', path: '/savina/moi/def', expiresAt: '', zalo: 'sent' });
    render(<ReentryDialog customer={customer} caps={caps({ canSendZalo: true })} onClose={jest.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: /Zalo OA/ }));
    await waitFor(() => expect(staffApi.reentryLink).toHaveBeenLastCalledWith('cus-1', true));
    expect(await screen.findByDisplayValue('connect.svndts.com/savina/moi/def')).toBeTruthy();
  });

  it('lỗi máy chủ (khách bị chặn, ngoài phạm vi) hiện ngay trong hộp', async () => {
    staffApi.reentryLink.mockRejectedValue(new Error('Khách đã bị chặn hoặc đã rời, không cấp lại link được.'));
    render(<ReentryDialog customer={customer} caps={caps()} onClose={jest.fn()} />);
    expect((await screen.findByRole('alert')).textContent).toMatch(/bị chặn/);
  });

  it('hộp Mời khách: SĐT của khách đã vào trả link vào lại, dòng phụ nói rõ', () => {
    expect(quickInviteSubtitle('reentry')).toBe('Khách đã vào: vào lại đúng tài khoản cũ · dùng 1 lần · 7 ngày');
    expect(quickInviteSubtitle('relinked')).toBe('Link mới, link cũ hết hiệu lực · mở được nhiều máy · 48 giờ');
    expect(quickInviteSubtitle('created')).toBe('Mở được trên nhiều máy · 48 giờ');
  });
});
