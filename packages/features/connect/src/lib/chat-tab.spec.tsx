/** @jest-environment jsdom */
import { render, waitFor } from '@testing-library/react';
import { act } from 'react';
import { ConnectChatTabRegistrar, watchCustomerUnread } from './chat-tab';

const mockRegister = jest.fn((_tab: unknown) => () => undefined);
const mockRegisterSource = jest.fn((_source: unknown) => () => undefined);
jest.mock('@enterprise-platform/feature-chat', () => ({
  registerChatExtraTab: (tab: unknown) => mockRegister(tab as never),
  registerChatListSource: (source: unknown) => mockRegisterSource(source as never),
}));
jest.mock('./staff-inbox', () => ({ CustomerInbox: () => null }));
let mockRealtime: ((event: { event: string }) => void) | undefined;
jest.mock('@enterprise-platform/shared-ui', () => ({
  subscribeRealtime: (listener: (event: { event: string }) => void) => {
    mockRealtime = listener;
    return () => {
      mockRealtime = undefined;
    };
  },
}));
jest.mock('./connect-api', () => ({ staffApi: { capabilities: jest.fn(), unread: jest.fn().mockResolvedValue({ unread: 4 }) } }));
// Nguồn danh sách chat thật kéo theo khung chat của Connect: ở đây chỉ cần một đối tượng cố định và lần gọi quyền.
jest.mock('./chat-list', () => {
  const api = require('./connect-api') as { staffApi: { capabilities: () => Promise<unknown> } };
  return { CONNECT_CHAT_LIST_SOURCE: { key: 'connect' }, loadCaps: () => api.staffApi.capabilities() };
});
const { staffApi } = require('./connect-api') as { staffApi: { capabilities: jest.Mock; unread: jest.Mock } };

describe('ConnectChatTabRegistrar (Connect trong khung chat)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    sessionStorage.clear();
  });

  it('không đăng ký gì khi Connect tắt, không có quyền, hoặc API lỗi; chat nội bộ không bị ảnh hưởng', async () => {
    for (const result of [() => Promise.resolve({ enabled: false, canView: false, canChat: false }), () => Promise.resolve({ enabled: true, canView: false, canChat: false }), () => Promise.reject(new Error('401')), () => { throw new TypeError('x is not a function'); }]) {
      sessionStorage.clear();
      staffApi.capabilities.mockImplementation(result);
      render(<ConnectChatTabRegistrar />);
      await waitFor(() => expect(staffApi.capabilities).toHaveBeenCalled());
      staffApi.capabilities.mockClear();
    }
    expect(mockRegister).not.toHaveBeenCalled();
    expect(mockRegisterSource).not.toHaveBeenCalled();
  });

  it('chỉ có quyền mời khách: khách của mình vào danh sách Tin nhắn (nguồn ngoài) nhưng KHÔNG có tab Khách hàng', async () => {
    staffApi.capabilities.mockResolvedValue({ enabled: true, canView: false, canChat: true });
    render(<ConnectChatTabRegistrar />);
    await waitFor(() => expect(mockRegisterSource).toHaveBeenCalledWith({ key: 'connect' }));
    expect(mockRegister).not.toHaveBeenCalled();
    expect(staffApi.unread).not.toHaveBeenCalled();
  });

  it('có quyền dùng Khách hàng: cả nguồn danh sách và tab "Khách hàng" (huy hiệu từ số chưa đọc); kết quả kiểm quyền được nhớ trong phiên', async () => {
    staffApi.capabilities.mockResolvedValue({ enabled: true, canView: true, canChat: true });
    const first = render(<ConnectChatTabRegistrar />);
    await waitFor(() => expect(mockRegister).toHaveBeenCalledWith(expect.objectContaining({ key: 'customers', label: 'Khách hàng', unread: 4 })));
    expect(mockRegisterSource).toHaveBeenCalledWith({ key: 'connect' });
    first.unmount();
    render(<ConnectChatTabRegistrar />);
    await waitFor(() => expect(mockRegister.mock.calls.length).toBeGreaterThan(1));
    expect(staffApi.capabilities).toHaveBeenCalledTimes(1);
  });

  it('huy hiệu tab Khách hàng lấy từ API đếm chưa đọc (không phải trang danh sách giới hạn 1 dòng) và cập nhật ngay khi có tín hiệu connect.staff.changed', async () => {
    jest.useFakeTimers();
    try {
      staffApi.unread.mockResolvedValueOnce({ unread: 2 }).mockResolvedValueOnce({ unread: 0 });
      const seen: number[] = [];
      const stop = watchCustomerUnread((n) => seen.push(n));
      await act(async () => undefined);
      expect(seen).toEqual([2]);
      act(() => {
        mockRealtime?.({ event: 'core.chat.changed' });
        mockRealtime?.({ event: 'connect.staff.changed' });
        mockRealtime?.({ event: 'connect.staff.changed' });
      });
      await act(async () => {
        jest.advanceTimersByTime(1_500);
      });
      // Gom nhịp: hai tín hiệu liền nhau chỉ hỏi lại một lần.
      expect(staffApi.unread).toHaveBeenCalledTimes(2);
      expect(seen).toEqual([2, 0]);
      stop();
      expect(mockRealtime).toBeUndefined();
    } finally {
      jest.useRealTimers();
    }
  });
});
