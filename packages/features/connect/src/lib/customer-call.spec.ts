/** @jest-environment jsdom */
import type { ConnectBackend } from './connect-api';
import { startCustomerCall } from './customer-call';

jest.mock('./connect-api', () => ({ staffApi: { createMeeting: jest.fn() } }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { staffApi } = require('./connect-api') as { staffApi: { createMeeting: jest.Mock } };

describe('Gọi khách bằng họp link', () => {
  it('tạo họp cho khách, gửi link khách vào hội thoại, mở phòng cho nhân viên', async () => {
    staffApi.createMeeting.mockResolvedValue({ code: 'abc123def456', path: '/meet/abc123def456', url: 'https://erp.test/meet/abc123def456', guestUrl: 'https://erp.test/meet/abc123def456?org=t1' });
    const send = jest.fn().mockResolvedValue({});
    const open = jest.fn();
    await startCustomerCall({ send } as unknown as ConnectBackend, 'c1', 'Anh Nam', open);
    expect(staffApi.createMeeting).toHaveBeenCalledWith('Trao đổi với Anh Nam');
    expect(send).toHaveBeenCalledWith('c1', expect.objectContaining({ body: 'Mời bạn vào cuộc gọi:\nhttps://erp.test/meet/abc123def456?org=t1' }));
    expect(open).toHaveBeenCalledWith('/meet/abc123def456');
  });

  it('không có link khách thì báo lỗi, không gửi gì', async () => {
    staffApi.createMeeting.mockResolvedValue({ code: 'x', path: '/meet/x', url: 'u' });
    const send = jest.fn();
    await expect(startCustomerCall({ send } as unknown as ConnectBackend, 'c1', 'Anh Nam', jest.fn())).rejects.toThrow(/họp bằng link/);
    expect(send).not.toHaveBeenCalled();
  });
});
