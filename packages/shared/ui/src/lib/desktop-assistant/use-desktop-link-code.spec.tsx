import { act, renderHook } from '@testing-library/react';
import * as api from './desktop-assistant-api';
import { useDesktopLinkCode } from './use-desktop-link-code';

jest.mock('./desktop-assistant-api', () => {
  const actual = jest.requireActual('./desktop-assistant-api');
  return { ...actual, createLinkCode: jest.fn(), listDesktopDevices: jest.fn() };
});

const createLinkCode = api.createLinkCode as jest.Mock;
const listDesktopDevices = api.listDesktopDevices as jest.Mock;
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });

describe('useDesktopLinkCode (một mã cho cả thẻ/trang)', () => {
  let clock: number;
  let issued: number;

  beforeEach(() => {
    jest.useFakeTimers();
    clock = 0;
    issued = 0;
    createLinkCode.mockReset();
    listDesktopDevices.mockReset();
    createLinkCode.mockImplementation(async () => {
      issued += 1;
      return { deviceCode: `dc-${issued}`, expiresIn: 900, downloadUrl: `/api/auth/v1/desktop/installer?code=dc-${issued}` };
    });
    listDesktopDevices.mockResolvedValue([{ id: 'cu', deviceName: 'PC', appVersion: null, os: 'windows', createdAt: '2026-12-01T00:00:00Z', lastSeenAt: null, online: false }]);
  });
  afterEach(() => jest.useRealTimers());

  it('xin sẵn đang dở mà có nơi gọi ensure (bấm cài cùng lúc): dùng chung MỘT lần xin, không có mã thứ hai', async () => {
    let release!: () => void;
    createLinkCode.mockImplementationOnce(
      () => new Promise((resolve) => {
        release = () => resolve({ deviceCode: 'dc-A', expiresIn: 900, downloadUrl: '/api/auth/v1/desktop/installer?code=dc-A' });
      }),
    );
    const { result } = renderHook(() => useDesktopLinkCode({ prefetch: true, now: () => clock }));
    await flush();
    expect(createLinkCode).toHaveBeenCalledTimes(1);
    let a: Promise<unknown> | undefined;
    let b: Promise<unknown> | undefined;
    act(() => {
      a = result.current.ensure();
      b = result.current.ensure();
    });
    release();
    await act(async () => {
      await a;
      await b;
    });
    expect(createLinkCode).toHaveBeenCalledTimes(1);
    await expect(a).resolves.toMatchObject({ deviceCode: 'dc-A', downloadUrl: '/api/auth/v1/desktop/installer?code=dc-A' });
    expect(result.current.code?.baseline?.has('cu')).toBe(true);
  });

  it('mã còn hạn thì ensure trả lại đúng mã đó; còn dưới 2 phút thì xin mã mới', async () => {
    const { result } = renderHook(() => useDesktopLinkCode({ prefetch: false, now: () => clock }));
    let first: unknown;
    await act(async () => { first = await result.current.ensure(); });
    let again: unknown;
    clock = 12 * 60_000;
    await act(async () => { again = await result.current.ensure(); });
    expect(again).toBe(first);
    expect(createLinkCode).toHaveBeenCalledTimes(1);
    clock = 13 * 60_000 + 1;
    await act(async () => { again = await result.current.ensure(); });
    expect(again).toMatchObject({ deviceCode: 'dc-2' });
  });

  it('xin sẵn: tự xin lại khi còn dưới 2 phút', async () => {
    const { result } = renderHook(() => useDesktopLinkCode({ prefetch: true, now: () => clock }));
    await flush();
    clock = 13 * 60_000;
    await act(async () => { await jest.advanceTimersByTimeAsync(13 * 60_000); });
    await flush();
    expect(result.current.code?.deviceCode).toBe('dc-2');
  });

  it('lỗi thì không tự xin lại liên tục; retry thì xin lại', async () => {
    createLinkCode.mockRejectedValueOnce(new api.DesktopAssistantApiError('quá nhiều lần', 429));
    const { result, rerender } = renderHook(() => useDesktopLinkCode({ prefetch: true, now: () => clock }));
    await flush();
    rerender();
    rerender();
    await flush();
    expect(result.current.error).toBe(true);
    expect(createLinkCode).toHaveBeenCalledTimes(1);
    act(() => result.current.retry());
    await flush();
    expect(result.current.error).toBe(false);
    expect(result.current.code?.deviceCode).toBe('dc-1');
  });

  it('consume (mã đã được trợ lý đổi): lần sau xin mã mới', async () => {
    const { result } = renderHook(() => useDesktopLinkCode({ prefetch: true, now: () => clock }));
    await flush();
    act(() => result.current.consume());
    await flush();
    expect(result.current.code?.deviceCode).toBe('dc-2');
  });
});
