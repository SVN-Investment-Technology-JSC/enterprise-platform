import { act, fireEvent, render, screen } from '@testing-library/react';
import { TenantLimitNotifier, resetTenantLimitNotifierCache } from './tenant-limit-notifier';
import { TENANT_LIMIT_BLOCKED_EVENT, type TenantLimitNotice } from './tenant-limit-notice';
import { openSupportContactDialog, resetSupportContactCache } from './support-contact';

jest.mock('./auth-fetch', () => ({ authFetch: jest.fn() }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { authFetch } = require('./auth-fetch') as { authFetch: jest.Mock };

const notice: TenantLimitNotice = {
  kind: 'limit',
  status: 402,
  code: 'TENANT_LIMIT_EXCEEDED',
  message: 'Công ty đã dùng 5/5 người dùng.',
  resourceKey: 'active_users',
};

const CONTACT = { displayName: 'Phòng hỗ trợ', phone: '0909123456', email: 'ql@congty.vn', message: 'Gọi trong giờ hành chính' };

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function block(principal: unknown, contact: unknown = CONTACT) {
  global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => principal });
  authFetch.mockResolvedValue({ ok: true, json: async () => contact });
  render(<TenantLimitNotifier />);
  await act(async () => {
    window.dispatchEvent(new CustomEvent(TENANT_LIMIT_BLOCKED_EVENT, { detail: notice }));
  });
  await flush();
}

describe('TenantLimitNotifier', () => {
  const originalFetch = global.fetch;
  beforeEach(() => {
    jest.clearAllMocks();
    resetTenantLimitNotifierCache();
    resetSupportContactCache();
  });
  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('bị chặn: hiện đúng message của máy chủ và thông tin liên hệ bấm được', async () => {
    await block({ kind: 'tenant-user', permissions: [] });
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain('Đã hết hạn mức của gói');
    expect(dialog.textContent).toContain(notice.message);
    expect(dialog.textContent).toContain('Phòng hỗ trợ');
    expect(dialog.textContent).toContain('Gọi trong giờ hành chính');
    expect(screen.getByRole('link', { name: '0909123456' }).getAttribute('href')).toBe('tel:0909123456');
    expect(screen.getByRole('link', { name: 'ql@congty.vn' }).getAttribute('href')).toBe('mailto:ql@congty.vn');
    // Người thường không có nút mở trang gói.
    expect(screen.queryByRole('button', { name: /Xem gói & hạn mức/ })).toBeNull();
  });

  it('quản trị tenant có nút mở trang Gói & hạn mức', async () => {
    await block({ kind: 'tenant-user', permissions: ['tenant.manage'] });
    expect(screen.getByRole('button', { name: /Xem gói & hạn mức/ })).toBeTruthy();
  });

  it('chưa cấu hình liên hệ: hiện chữ hướng dẫn, không bịa thông tin', async () => {
    await block({ kind: 'tenant-user', permissions: [] }, { displayName: null, phone: null, email: null, zalo: null, website: null, workingHours: null, message: null, updatedAt: null });
    expect(screen.getByRole('dialog').textContent).toContain('Vui lòng liên hệ quản trị hệ thống');
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('bị chặn liên tiếp chỉ có một hộp thoại, nội dung lấy theo lần mới nhất', async () => {
    await block({ kind: 'tenant-user', permissions: [] });
    await act(async () => {
      window.dispatchEvent(new CustomEvent(TENANT_LIMIT_BLOCKED_EVENT, { detail: { ...notice, kind: 'feature', message: 'Tính năng chưa bật.' } }));
    });
    await flush();
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(screen.getByRole('dialog').textContent).toContain('Tính năng chưa bật.');
  });

  it('đóng khi bấm ra ngoài, không đóng khi bấm bên trong', async () => {
    await block({ kind: 'tenant-user', permissions: [] });
    fireEvent.mouseDown(screen.getByRole('dialog'));
    expect(screen.queryByRole('dialog')).not.toBeNull();
    fireEvent.mouseDown(screen.getByTestId('support-contact-overlay'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('mở từ nơi khác (hết dùng thử) với thông tin liên hệ có sẵn thì không tải lại', async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ kind: 'tenant-user', permissions: [] }) });
    render(<TenantLimitNotifier />);
    await act(async () => {
      openSupportContactDialog({ context: 'trial_expired', message: 'Đã hết thời gian dùng thử.', contact: CONTACT });
    });
    await flush();
    expect(authFetch).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog').textContent).toContain('Đã hết thời gian dùng thử');
    expect(screen.getByRole('dialog').textContent).toContain('0909123456');
  });
});
