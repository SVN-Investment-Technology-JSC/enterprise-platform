import { setConnectCallStarter, startConnectCall } from '@enterprise-platform/feature-chat/connect-call';
import { installStaffConnectCalls } from './staff-calls';

/** Nút gọi của hộp thư khách (call-slot, phía nhân viên) đi vào lớp cuộc gọi thật: trang có `CallProvider` thì dùng nó, không thì mở cửa sổ `/call?...&connect=1`. */
describe('nút gọi nhân viên → cuộc gọi khách thật', () => {
  it('đăng ký sẵn khi nạp gói; có CallProvider thì gọi qua nó với đúng media', () => {
    installStaffConnectCalls();
    const calls: string[] = [];
    const off = setConnectCallStarter((id, media, title) => void calls.push(`${id}:${media}:${title}`));
    startConnectCall('conv-1', 'video', 'Chị Mai');
    expect(calls).toEqual(['conv-1:video:Chị Mai']);
    off();
  });

  it('không có CallProvider: mở cửa sổ cuộc gọi riêng có connect=1', () => {
    const open = jest.spyOn(window, 'open').mockReturnValue(null);
    startConnectCall('11111111-1111-4111-8111-111111111111', 'audio', 'Anh Tú');
    expect(open).toHaveBeenCalledWith(expect.stringContaining('connect=1'), 'ep-call-window', expect.any(String));
    open.mockRestore();
  });
});
