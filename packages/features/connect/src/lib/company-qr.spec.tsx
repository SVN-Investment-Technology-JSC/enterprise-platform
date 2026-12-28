/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ConnectStaffCapabilities } from '@enterprise-platform/contracts-connect';
import { QuickInviteDialog } from './quick-invite';

jest.mock('qrcode', () => ({ __esModule: true, default: { toDataURL: () => Promise.resolve('data:image/png;base64,AA') } }));
jest.mock('@enterprise-platform/shared-ui', () => ({ SearchableSelect: () => null, toast: Object.assign(jest.fn(), { success: jest.fn(), error: jest.fn() }) }));
jest.mock('./connect-api', () => ({ staffApi: { companyLink: jest.fn(), rotateCompanyLink: jest.fn(), quickInvite: jest.fn() } }));
jest.mock('./crm-api', () => ({ staffCrmApi: { capabilities: () => Promise.resolve({ canLink: false }) } }));
const { staffApi } = require('./connect-api') as { staffApi: Record<string, jest.Mock> };

const caps = (over: Partial<ConnectStaffCapabilities> = {}) =>
  ({
    enabled: true, canChat: true, canView: true, canManage: false, canInvite: true, canManageGroups: false, canViewAll: false, canMessageAnyCustomer: false, canManageSharedInbox: false, canConfigure: false,
    canSendZalo: false, canCall: false, portalOrigin: 'https://connect.svndts.com', app: { name: 'SVN ERP', iosUrl: null, androidUrl: null, androidPackage: null }, tenantName: 'SAVINA', ...over,
  }) as ConnectStaffCapabilities;
const open = (c: ConnectStaffCapabilities) => {
  render(<QuickInviteDialog caps={c} onClose={jest.fn()} onOpenConversation={jest.fn()} />);
  fireEvent.click(screen.getByRole('tab', { name: /QR công ty/ }));
};

describe('Hộp "Mời khách" › mục "QR công ty"', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    staffApi.companyLink.mockResolvedValue({ path: '/savina/c/abc', shortCode: 'SVN-4K7Q', createdAt: '2026-12-01T00:00:00.000Z' });
  });

  it('mặc định ở "Mời một khách"; chưa bấm thì không tải QR công ty', () => {
    render(<QuickInviteDialog caps={caps()} onClose={jest.fn()} onOpenConversation={jest.fn()} />);
    expect(screen.getByRole('tab', { name: 'Mời một khách' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('button', { name: 'Mời' })).toBeTruthy();
    expect(staffApi.companyLink).not.toHaveBeenCalled();
  });

  it('người mời (không phải quản trị): QR + mã + link + [Sao chép link] [Tải mã QR], không có "Đổi mã"', async () => {
    open(caps());
    expect(await screen.findByDisplayValue('connect.svndts.com/savina/c/abc')).toBeTruthy();
    expect(screen.getByRole('tab', { name: /QR công ty/ }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByText('SVN-4K7Q')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sao chép mã' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Sao chép link/ }).className).toMatch(/primary/);
    expect(screen.getByRole('button', { name: /Tải mã QR/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Đổi mã/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Mời' })).toBeNull();
  });

  it('"Tải mã QR": tải ảnh in được, tên tệp theo tên công ty', async () => {
    const clicked: Array<{ href: string; download: string }> = [];
    const spy = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicked.push({ href: this.href, download: this.download });
    });
    const quiet = jest.spyOn(console, 'error').mockImplementation(() => undefined); // jsdom chưa có canvas: rơi về ảnh QR gốc
    try {
      open(caps());
      fireEvent.click(await screen.findByRole('button', { name: /Tải mã QR/ }));
      await waitFor(() => expect(clicked).toEqual([{ href: 'data:image/png;base64,AA', download: 'qr-cong-ty-savina.png' }]));
    } finally {
      spy.mockRestore();
      quiet.mockRestore();
    }
  });

  it('quản trị (canRotateCompanyLink): "Đổi mã" hỏi lại một dòng rồi mới đổi; Huỷ thì giữ nguyên', async () => {
    staffApi.rotateCompanyLink.mockResolvedValue({ path: '/savina/c/new', shortCode: 'SVN-9P2M', createdAt: '2026-12-24T00:00:00.000Z' });
    open(caps({ canConfigure: true, canRotateCompanyLink: true }));
    fireEvent.click(await screen.findByRole('button', { name: /Đổi mã/ }));
    expect(screen.getByText('QR đã in sẽ không dùng được nữa')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Huỷ' }));
    expect(staffApi.rotateCompanyLink).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Đổi mã/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Đổi mã' }));
    expect(await screen.findByDisplayValue('connect.svndts.com/savina/c/new')).toBeTruthy();
    expect(staffApi.rotateCompanyLink).toHaveBeenCalledTimes(1);
  });

  it('"Đổi mã" theo canRotateCompanyLink; máy chủ cũ không có trường này thì dựa vào canConfigure', async () => {
    open(caps({ canConfigure: true, canRotateCompanyLink: false }));
    expect(await screen.findByDisplayValue('connect.svndts.com/savina/c/abc')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Đổi mã/ })).toBeNull();
  });

  it('máy chủ cũ (không trả canRotateCompanyLink): quản trị vẫn thấy "Đổi mã"', async () => {
    open(caps({ canConfigure: true }));
    expect(await screen.findByRole('button', { name: /Đổi mã/ })).toBeTruthy();
  });

  it('máy chủ từ chối (chưa được cấp quyền mời) thì báo ngay trong hộp', async () => {
    staffApi.companyLink.mockRejectedValue(new Error('Bạn chưa được cấp quyền mời khách.'));
    open(caps());
    expect((await screen.findByRole('alert')).textContent).toMatch(/quyền mời khách/);
  });
});
