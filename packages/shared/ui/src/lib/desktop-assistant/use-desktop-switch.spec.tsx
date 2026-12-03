import { act, renderHook } from '@testing-library/react';
import * as api from './desktop-assistant-api';
import type { DesktopDevice } from './desktop-assistant-contract';
import { useDesktopLinkCode } from './use-desktop-link-code';
import { useDesktopSwitch, type DesktopSwitchOptions } from './use-desktop-switch';

jest.mock('./desktop-assistant-api', () => {
  const actual = jest.requireActual('./desktop-assistant-api');
  return { ...actual, createLinkCode: jest.fn(), listDesktopDevices: jest.fn() };
});

const createLinkCode = api.createLinkCode as jest.Mock;
const listDesktopDevices = api.listDesktopDevices as jest.Mock;
const device = (id: string): DesktopDevice => ({
  id,
  deviceName: `PC-${id}`,
  appVersion: '0.2.0',
  os: 'windows',
  createdAt: '2026-12-03T10:00:00Z',
  lastSeenAt: null,
  online: true,
});
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });

describe('useDesktopSwitch (chuyển trợ lý một cú bấm)', () => {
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
      return { deviceCode: `dc-${issued}`, expiresIn: 900, downloadUrl: '/x' };
    });
    listDesktopDevices.mockResolvedValue([device('cu')]);
  });
  afterEach(() => jest.useRealTimers());

  /** Thẻ/trang thật: một nguồn mã chung + hook chuyển dùng nguồn đó. */
  const useHarness = (enabled: boolean, options: DesktopSwitchOptions = {}) => {
    const source = useDesktopLinkCode({ prefetch: enabled, now: () => clock });
    return useDesktopSwitch(source, { now: () => clock, ...options });
  };
  const mount = (enabled = true) =>
    renderHook((props: { enabled: boolean }) => useHarness(props.enabled), { initialProps: { enabled } });

  it('chưa bật thì không xin mã; bật thì xin sẵn một mã và có liên kết mở app', async () => {
    const { result, rerender } = mount(false);
    await flush();
    expect(createLinkCode).not.toHaveBeenCalled();
    expect(result.current.href).toBeUndefined();
    rerender({ enabled: true });
    await flush();
    expect(createLinkCode).toHaveBeenCalledTimes(1);
    expect(result.current.href).toBe('svnerp-assistant://link?code=dc-1');
  });

  it('còn dưới 2 phút thì xin lại mã (khi chưa bấm)', async () => {
    const { result } = mount();
    await flush();
    clock = 13 * 60_000;
    await act(async () => { await jest.advanceTimersByTimeAsync(13 * 60_000); });
    await flush();
    expect(createLinkCode).toHaveBeenCalledTimes(2);
    expect(result.current.href).toBe('svnerp-assistant://link?code=dc-2');
  });

  it('tab quay lại sau khi ẩn lâu mà mã sắp hết: xin lại ngay', async () => {
    mount();
    await flush();
    clock = 14 * 60_000;
    const visibility = jest.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await flush();
    visibility.mockRestore();
    expect(createLinkCode).toHaveBeenCalledTimes(2);
  });

  it('sau khi bấm: hỏi mỗi 1,5 giây trong 2 phút đầu, rồi thưa dần (5 giây)', async () => {
    const { result } = mount();
    await flush();
    const before = listDesktopDevices.mock.calls.length;
    act(() => result.current.onOpen());
    expect(result.current.phase).toBe('waiting');
    for (let i = 0; i < 4; i += 1) {
      clock += 1_500;
      await act(async () => { await jest.advanceTimersByTimeAsync(1_500); });
    }
    expect(listDesktopDevices.mock.calls.length - before).toBe(4);
    clock = 3 * 60_000;
    await act(async () => { await jest.advanceTimersByTimeAsync(1_500); });
    const atSlow = listDesktopDevices.mock.calls.length;
    clock += 1_500;
    await act(async () => { await jest.advanceTimersByTimeAsync(1_500); });
    expect(listDesktopDevices.mock.calls.length).toBe(atSlow);
    clock += 3_500;
    await act(async () => { await jest.advanceTimersByTimeAsync(3_500); });
    expect(listDesktopDevices.mock.calls.length).toBe(atSlow + 1);
  });

  it('thấy máy mới (so với lúc xin mã) thì xong ngay, báo onLinked, xin mã mới cho lần sau', async () => {
    const onLinked = jest.fn();
    const { result } = renderHook(() => useHarness(true, { onLinked }));
    await flush();
    act(() => result.current.onOpen());
    listDesktopDevices.mockResolvedValue([device('cu'), device('moi')]);
    clock += 1_500;
    await act(async () => { await jest.advanceTimersByTimeAsync(1_500); });
    expect(result.current.phase).toBe('linked');
    expect(result.current.device?.id).toBe('moi');
    expect(onLinked).toHaveBeenCalledTimes(1);
    await flush();
    expect(createLinkCode).toHaveBeenCalledTimes(2);
  });

  it('trợ lý nhận mã rất nhanh (máy mới có ngay ở lượt hỏi đầu): vẫn nhận ra vì danh sách gốc lấy lúc xin mã', async () => {
    const { result } = mount();
    await flush();
    listDesktopDevices.mockResolvedValue([device('cu'), device('moi')]);
    act(() => result.current.onOpen());
    clock += 1_500;
    await act(async () => { await jest.advanceTimersByTimeAsync(1_500); });
    expect(result.current.phase).toBe('linked');
  });

  it('15 giây chưa thấy thì stale (gợi ý cài) nhưng vẫn chờ; hết 15 phút thì về chưa bấm và xin mã mới', async () => {
    const { result } = mount();
    await flush();
    act(() => result.current.onOpen());
    clock = 15_000;
    await act(async () => { await jest.advanceTimersByTimeAsync(1_500); });
    expect(result.current.stale).toBe(true);
    expect(result.current.phase).toBe('waiting');
    clock = 15 * 60_000;
    await act(async () => { await jest.advanceTimersByTimeAsync(5_000); });
    await flush();
    expect(result.current.phase).toBe('idle');
    expect(result.current.stale).toBe(false);
    expect(createLinkCode).toHaveBeenCalledTimes(2);
  });

  it('xin mã lỗi: error, không có liên kết; retry xin lại', async () => {
    createLinkCode.mockRejectedValueOnce(new api.DesktopAssistantApiError('quá nhiều lần', 429));
    const { result } = mount();
    await flush();
    expect(result.current.error).toBe(true);
    expect(result.current.href).toBeUndefined();
    await act(async () => { result.current.retry(); });
    await flush();
    expect(result.current.error).toBe(false);
    expect(result.current.href).toBe('svnerp-assistant://link?code=dc-1');
  });
});
