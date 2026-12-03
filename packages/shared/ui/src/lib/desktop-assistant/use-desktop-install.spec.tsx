import { act, renderHook } from '@testing-library/react';
import { useDesktopInstall } from './use-desktop-install';
import * as api from './desktop-assistant-api';
import type { DesktopDevice } from './desktop-assistant-contract';

jest.mock('./desktop-assistant-api', () => {
  const actual = jest.requireActual('./desktop-assistant-api');
  return { ...actual, createLinkCode: jest.fn(), checkInstallerAvailable: jest.fn(), listDesktopDevices: jest.fn() };
});

const createLinkCode = api.createLinkCode as jest.Mock;
const listDesktopDevices = api.listDesktopDevices as jest.Mock;
const checkInstallerAvailable = api.checkInstallerAvailable as jest.Mock;
const LINK = { deviceCode: 'dc', expiresIn: 900, downloadUrl: '/api/auth/v1/desktop/installer?code=dc' };

const device = (id: string, createdAt = '2026-12-03T10:00:00Z'): DesktopDevice => ({
  id,
  deviceName: `PC-${id}`,
  appVersion: '0.2.0',
  os: 'windows',
  createdAt,
  lastSeenAt: null,
  online: false,
});

/** Cho các lời hứa đang chờ chạy xong trong khi đồng hồ giả đứng yên. */
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

describe('useDesktopInstall (cài một chạm)', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    createLinkCode.mockReset();
    listDesktopDevices.mockReset();
    checkInstallerAvailable.mockReset();
    checkInstallerAvailable.mockResolvedValue(undefined);
  });
  afterEach(() => jest.useRealTimers());

  it('bấm: xin mã, kiểm tra đường tải, tải đúng một lần bằng đường tải có mã, rồi chờ', async () => {
    createLinkCode.mockResolvedValue(LINK);
    listDesktopDevices.mockResolvedValue([]);
    const startDownload = jest.fn();
    const { result } = renderHook(() => useDesktopInstall({ startDownload }));
    expect(result.current.state.phase).toBe('idle');
    await act(async () => { await result.current.start(); });
    expect(createLinkCode).toHaveBeenCalledTimes(1);
    expect(checkInstallerAvailable).toHaveBeenCalledWith(LINK.downloadUrl);
    expect(startDownload).toHaveBeenCalledTimes(1);
    expect(startDownload).toHaveBeenCalledWith(LINK.downloadUrl);
    expect(result.current.state).toEqual({ phase: 'waiting', mode: 'install', deviceCode: 'dc', downloadUrl: LINK.downloadUrl });
  });

  it('mã hết hạn (404) hoặc chưa phát hành (503) khi thăm dò đường tải: báo lỗi thân thiện, KHÔNG tải, KHÔNG hỏi danh sách máy', async () => {
    createLinkCode.mockResolvedValue(LINK);
    listDesktopDevices.mockResolvedValue([]);
    for (const [status, message] of [
      [404, 'Mã cài đặt đã hết hạn.'],
      [503, 'Chưa có bản trợ lý để tải về.'],
    ] as const) {
      checkInstallerAvailable.mockRejectedValueOnce(new api.DesktopAssistantApiError(message, status));
      const startDownload = jest.fn();
      const { result, unmount } = renderHook(() => useDesktopInstall({ startDownload }));
      await act(async () => { await result.current.start(); });
      expect(result.current.state).toEqual({ phase: 'error', mode: 'install', error: message });
      expect(startDownload).not.toHaveBeenCalled();
      const calls = listDesktopDevices.mock.calls.length;
      await act(async () => { await jest.advanceTimersByTimeAsync(10_000); });
      expect(listDesktopDevices.mock.calls.length).toBe(calls);
      unmount();
    }
  });

  it('hỏi danh sách máy mỗi 3 giây; thấy máy mới thì chuyển sang đã liên kết, báo một lần và ngừng hỏi', async () => {
    createLinkCode.mockResolvedValue(LINK);
    listDesktopDevices.mockResolvedValueOnce([device('cu')]).mockResolvedValue([device('cu')]);
    const onLinked = jest.fn();
    const { result } = renderHook(() => useDesktopInstall({ startDownload: jest.fn(), onLinked }));
    await act(async () => { await result.current.start(); });

    await act(async () => { await jest.advanceTimersByTimeAsync(3_000); });
    expect(result.current.state.phase).toBe('waiting');

    listDesktopDevices.mockResolvedValue([device('cu'), device('moi')]);
    await act(async () => { await jest.advanceTimersByTimeAsync(3_000); });
    expect(result.current.state.phase).toBe('linked');
    expect(result.current.state.device?.id).toBe('moi');
    expect(result.current.state.deviceCode).toBeUndefined();
    expect(onLinked).toHaveBeenCalledTimes(1);

    const calls = listDesktopDevices.mock.calls.length;
    await act(async () => { await jest.advanceTimersByTimeAsync(30_000); });
    expect(listDesktopDevices.mock.calls.length).toBe(calls);
  });

  it('không lấy được danh sách máy lúc đầu thì chỉ tính máy liên kết gần đây, máy cũ không bị nhận nhầm', async () => {
    createLinkCode.mockResolvedValue(LINK);
    const now = Date.UTC(2026, 11, 3, 10, 0, 0);
    listDesktopDevices.mockRejectedValueOnce(new Error('lỗi')).mockResolvedValue([device('cu', '2026-11-01T00:00:00Z')]);
    const { result } = renderHook(() => useDesktopInstall({ startDownload: jest.fn(), now: () => now }));
    await act(async () => { await result.current.start(); });
    await act(async () => { await jest.advanceTimersByTimeAsync(3_000); });
    expect(result.current.state.phase).toBe('waiting');

    listDesktopDevices.mockResolvedValue([device('moi', '2026-12-03T10:00:05Z')]);
    await act(async () => { await jest.advanceTimersByTimeAsync(3_000); });
    expect(result.current.state.phase).toBe('linked');
  });

  it('lỗi mạng thoáng qua khi hỏi thì vẫn hỏi tiếp; quá 15 phút thì hết hạn và ngừng hỏi', async () => {
    createLinkCode.mockResolvedValue(LINK);
    listDesktopDevices.mockResolvedValueOnce([]).mockRejectedValue(new Error('mạng'));
    let clock = 0;
    const { result } = renderHook(() => useDesktopInstall({ startDownload: jest.fn(), now: () => clock }));
    await act(async () => { await result.current.start(); });
    await act(async () => { await jest.advanceTimersByTimeAsync(3_000); });
    expect(result.current.state.phase).toBe('waiting');

    clock = 15 * 60_000;
    await act(async () => { await jest.advanceTimersByTimeAsync(3_000); });
    expect(result.current.state).toEqual({ phase: 'expired', mode: 'install' });
    const calls = listDesktopDevices.mock.calls.length;
    await act(async () => { await jest.advanceTimersByTimeAsync(30_000); });
    expect(listDesktopDevices.mock.calls.length).toBe(calls);
  });

  it('xin mã lỗi thì báo lỗi và KHÔNG tải bộ cài', async () => {
    createLinkCode.mockRejectedValue(new api.DesktopAssistantApiError('Bạn thử quá nhiều lần.', 429));
    listDesktopDevices.mockResolvedValue([]);
    const startDownload = jest.fn();
    const { result } = renderHook(() => useDesktopInstall({ startDownload }));
    await act(async () => { await result.current.start(); });
    expect(result.current.state).toEqual({ phase: 'error', mode: 'install', error: 'Bạn thử quá nhiều lần.' });
    expect(startDownload).not.toHaveBeenCalled();
  });

  it('đóng giữa chừng (reset) thì ngừng hỏi và không báo gì nữa', async () => {
    createLinkCode.mockResolvedValue(LINK);
    listDesktopDevices.mockResolvedValue([]);
    const onLinked = jest.fn();
    const { result } = renderHook(() => useDesktopInstall({ startDownload: jest.fn(), onLinked }));
    await act(async () => { await result.current.start(); });
    act(() => result.current.reset());
    listDesktopDevices.mockResolvedValue([device('moi')]);
    await act(async () => { await jest.advanceTimersByTimeAsync(10_000); });
    expect(result.current.state.phase).toBe('idle');
    expect(onLinked).not.toHaveBeenCalled();
    await flush();
  });

  describe('chuyển trợ lý sang tài khoản này (mục 5i)', () => {
    it('xin mã nhưng KHÔNG thăm dò đường tải và KHÔNG tải bộ cài; trạng thái chờ có mã để mở trợ lý', async () => {
      createLinkCode.mockResolvedValue(LINK);
      listDesktopDevices.mockResolvedValue([device('cu')]);
      const startDownload = jest.fn();
      const { result } = renderHook(() => useDesktopInstall({ startDownload }));
      await act(async () => { await result.current.startSwitch(); });
      expect(createLinkCode).toHaveBeenCalledTimes(1);
      expect(checkInstallerAvailable).not.toHaveBeenCalled();
      expect(startDownload).not.toHaveBeenCalled();
      expect(result.current.state).toEqual({ phase: 'waiting', mode: 'switch', deviceCode: 'dc' });
    });

    it('thấy máy mới trong danh sách thì báo đã chuyển; máy cũ không bị nhận nhầm', async () => {
      createLinkCode.mockResolvedValue(LINK);
      listDesktopDevices.mockResolvedValue([device('cu')]);
      const onLinked = jest.fn();
      const { result } = renderHook(() => useDesktopInstall({ onLinked }));
      await act(async () => { await result.current.startSwitch(); });
      await act(async () => { await jest.advanceTimersByTimeAsync(3_000); });
      expect(result.current.state.phase).toBe('waiting');
      listDesktopDevices.mockResolvedValue([device('cu'), device('moi')]);
      await act(async () => { await jest.advanceTimersByTimeAsync(3_000); });
      expect(result.current.state).toMatchObject({ phase: 'linked', mode: 'switch' });
      expect(result.current.state.device?.id).toBe('moi');
      expect(onLinked).toHaveBeenCalledTimes(1);
    });

    it('sau 20 giây chưa thấy gì thì gợi ý cài (stale) nhưng vẫn chờ tiếp; thấy máy sau đó vẫn báo đã chuyển', async () => {
      createLinkCode.mockResolvedValue(LINK);
      listDesktopDevices.mockResolvedValue([]);
      let clock = 0;
      const { result } = renderHook(() => useDesktopInstall({ now: () => clock }));
      await act(async () => { await result.current.startSwitch(); });
      clock = 19_000;
      await act(async () => { await jest.advanceTimersByTimeAsync(3_000); });
      expect(result.current.state.stale).toBeUndefined();
      clock = 21_000;
      await act(async () => { await jest.advanceTimersByTimeAsync(3_000); });
      expect(result.current.state).toMatchObject({ phase: 'waiting', mode: 'switch', stale: true });
      listDesktopDevices.mockResolvedValue([device('moi')]);
      await act(async () => { await jest.advanceTimersByTimeAsync(3_000); });
      expect(result.current.state.phase).toBe('linked');
    });

    it('chế độ cài không bao giờ có cờ stale; gợi ý cài sau đó dùng chế độ cài (tải bộ cài có mã mới)', async () => {
      createLinkCode.mockResolvedValue(LINK);
      listDesktopDevices.mockResolvedValue([]);
      const startDownload = jest.fn();
      let clock = 0;
      const { result } = renderHook(() => useDesktopInstall({ now: () => clock, startDownload }));
      await act(async () => { await result.current.start(); });
      clock = 60_000;
      await act(async () => { await jest.advanceTimersByTimeAsync(3_000); });
      expect(result.current.state.stale).toBeUndefined();
      await act(async () => { await result.current.startSwitch(); });
      clock += 25_000;
      await act(async () => { await jest.advanceTimersByTimeAsync(3_000); });
      expect(result.current.state.stale).toBe(true);
      await act(async () => { await result.current.start(); });
      expect(startDownload).toHaveBeenCalledTimes(2);
      expect(result.current.state).toMatchObject({ phase: 'waiting', mode: 'install' });
      expect(result.current.state.stale).toBeUndefined();
    });

    it('xin mã lỗi: báo lỗi (mode switch), không tải', async () => {
      createLinkCode.mockRejectedValue(new api.DesktopAssistantApiError('Bạn thử quá nhiều lần.', 429));
      const startDownload = jest.fn();
      const { result } = renderHook(() => useDesktopInstall({ startDownload }));
      await act(async () => { await result.current.startSwitch(); });
      expect(result.current.state).toEqual({ phase: 'error', mode: 'switch', error: 'Bạn thử quá nhiều lần.' });
      expect(startDownload).not.toHaveBeenCalled();
    });

    it('hết 15 phút: expired (mode switch)', async () => {
      createLinkCode.mockResolvedValue(LINK);
      listDesktopDevices.mockResolvedValue([]);
      let clock = 0;
      const { result } = renderHook(() => useDesktopInstall({ now: () => clock }));
      await act(async () => { await result.current.startSwitch(); });
      clock = 15 * 60_000;
      await act(async () => { await jest.advanceTimersByTimeAsync(3_000); });
      expect(result.current.state).toEqual({ phase: 'expired', mode: 'switch' });
    });
  });
});

