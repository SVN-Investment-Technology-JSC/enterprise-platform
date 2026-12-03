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
    expect(result.current.state).toEqual({ phase: 'waiting', deviceCode: 'dc', downloadUrl: LINK.downloadUrl });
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
      expect(result.current.state).toEqual({ phase: 'error', error: message });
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
    expect(result.current.state).toEqual({ phase: 'expired' });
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
    expect(result.current.state).toEqual({ phase: 'error', error: 'Bạn thử quá nhiều lần.' });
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
});
