/** @jest-environment jsdom */
import { render, waitFor } from '@testing-library/react';
import { ConnectChatTabRegistrar } from './chat-tab';

const mockRegister = jest.fn((_tab: unknown) => () => undefined);
jest.mock('@enterprise-platform/feature-chat', () => ({ registerChatExtraTab: (tab: unknown) => mockRegister(tab as never) }));
jest.mock('./staff-inbox', () => ({ CustomerInbox: () => null }));
jest.mock('./connect-api', () => ({ staffApi: { capabilities: jest.fn(), inbox: jest.fn().mockResolvedValue({ items: [], unreadTotal: 4 }) } }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { staffApi } = require('./connect-api') as { staffApi: { capabilities: jest.Mock; inbox: jest.Mock } };

describe('ConnectChatTabRegistrar (tab Khách hàng trong khung chat)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    sessionStorage.clear();
  });

  it('không đăng ký khi Connect tắt, không có quyền, hoặc API lỗi; chat nội bộ không bị ảnh hưởng', async () => {
    for (const result of [() => Promise.resolve({ enabled: false, canView: false }), () => Promise.resolve({ enabled: true, canView: false }), () => Promise.reject(new Error('401')), () => { throw new TypeError('x is not a function'); }]) {
      sessionStorage.clear();
      staffApi.capabilities.mockImplementation(result);
      render(<ConnectChatTabRegistrar />);
      await waitFor(() => expect(staffApi.capabilities).toHaveBeenCalled());
      staffApi.capabilities.mockClear();
    }
    expect(mockRegister).not.toHaveBeenCalled();
  });

  it('đăng ký tab "Khách hàng" khi bật và có quyền; huy hiệu lấy từ số chưa đọc; kết quả kiểm quyền được nhớ trong phiên', async () => {
    staffApi.capabilities.mockResolvedValue({ enabled: true, canView: true });
    const first = render(<ConnectChatTabRegistrar />);
    await waitFor(() => expect(mockRegister).toHaveBeenCalledWith(expect.objectContaining({ key: 'customers', label: 'Khách hàng', unread: 4 })));
    first.unmount();
    render(<ConnectChatTabRegistrar />);
    await waitFor(() => expect(mockRegister.mock.calls.length).toBeGreaterThan(1));
    expect(staffApi.capabilities).toHaveBeenCalledTimes(1);
  });
});
