import { render } from '@testing-library/react';
import { act } from 'react';
import {
  BUILD_CHECK_INTERVAL_MS,
  BUILD_RELOAD_COOLDOWN_MS,
  BUILD_RELOAD_GUARD_KEY,
  BUILD_RETRY_MS,
  createBuildWatcher,
  fetchWebBuildId,
  hasUnsentText,
  holdReload,
  isReloadHeld,
  type BuildStorage,
} from './web-build-reload';
import { useWebBuildReload } from './use-web-build-reload';
import { reloadPage } from './page-reload';

jest.mock('./page-reload', () => ({ reloadPage: jest.fn() }));

function memoryStorage(): BuildStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (key) => data.get(key) ?? null, setItem: (key, value) => void data.set(key, value) };
}

const reply = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

function setup(overrides: Partial<Parameters<typeof createBuildWatcher>[0]> = {}) {
  let clock = 1_000_000;
  const storage = memoryStorage();
  const reload = jest.fn();
  const fetchServerId = jest.fn(async (): Promise<string | null> => 'new');
  const watcher = createBuildWatcher({
    currentId: 'old',
    fetchServerId,
    isBusy: () => false,
    reload,
    storage,
    now: () => clock,
    ...overrides,
  });
  return { watcher, reload, fetchServerId, storage, advance: (ms: number) => (clock += ms) };
}

describe('createBuildWatcher', () => {
  it('mã khác và đang rảnh thì tải lại, ghi mốc chống vòng lặp', async () => {
    const { watcher, reload, storage } = setup();
    await expect(watcher.check()).resolves.toBe('reloaded');
    expect(reload).toHaveBeenCalledTimes(1);
    expect(storage.data.get(BUILD_RELOAD_GUARD_KEY)).toBe('1000000');
  });

  it('cùng mã thì không tải lại', async () => {
    const { watcher, reload } = setup({ fetchServerId: async () => 'old' });
    await expect(watcher.check()).resolves.toBe('same');
    expect(reload).not.toHaveBeenCalled();
    expect(watcher.outdated()).toBe(false);
  });

  it('đang bận thì hoãn, hết bận thì tải lại ở lần thử sau mà không hỏi lại máy chủ', async () => {
    let busy = true;
    const { watcher, reload, fetchServerId } = setup({ isBusy: () => busy });
    await expect(watcher.check()).resolves.toBe('busy');
    expect(reload).not.toHaveBeenCalled();
    expect(watcher.outdated()).toBe(true);
    expect(watcher.retry()).toBe('busy');
    busy = false;
    expect(watcher.retry()).toBe('reloaded');
    expect(reload).toHaveBeenCalledTimes(1);
    expect(fetchServerId).toHaveBeenCalledTimes(1);
  });

  it('tối đa một lần tải lại mỗi 30 phút', async () => {
    const { watcher, reload, advance } = setup();
    await watcher.check();
    expect(reload).toHaveBeenCalledTimes(1);
    advance(BUILD_RELOAD_COOLDOWN_MS - 1000);
    await expect(watcher.check({ force: true })).resolves.toBe('throttled');
    expect(reload).toHaveBeenCalledTimes(1);
    advance(2000);
    expect(watcher.retry()).toBe('reloaded');
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it('mốc tải lại ở tương lai (đồng hồ chỉnh) không chặn mãi', async () => {
    const { watcher, reload, storage } = setup();
    storage.data.set(BUILD_RELOAD_GUARD_KEY, String(9_999_999_999));
    await watcher.check();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('không có kho tạm của tab thì không tải lại (không chặn được vòng lặp)', async () => {
    const { watcher, reload } = setup({ storage: null });
    await expect(watcher.check()).resolves.toBe('throttled');
    expect(reload).not.toHaveBeenCalled();
  });

  it('lỗi mạng, HTTP lỗi hay thiếu mã thì bỏ qua êm', async () => {
    const failing = setup({ fetchServerId: async () => Promise.reject(new Error('mạng')) });
    await expect(failing.watcher.check()).resolves.toBe('error');
    const empty = setup({ fetchServerId: async () => null });
    await expect(empty.watcher.check()).resolves.toBe('error');
    expect(failing.reload).not.toHaveBeenCalled();
    expect(empty.reload).not.toHaveBeenCalled();
  });

  it('không có mã trong JS thì tắt hẳn, không hỏi máy chủ', async () => {
    const { watcher, fetchServerId } = setup({ currentId: undefined });
    await expect(watcher.check()).resolves.toBe('disabled');
    expect(fetchServerId).not.toHaveBeenCalled();
  });

  it('giới hạn tần suất hỏi máy chủ khi focus liên tục, trừ khi force', async () => {
    const fetchServerId = jest.fn(async (): Promise<string | null> => 'old');
    const { watcher, advance } = setup({ fetchServerId });
    await watcher.check();
    await expect(watcher.check()).resolves.toBe('skipped');
    advance(61_000);
    await watcher.check();
    expect(fetchServerId).toHaveBeenCalledTimes(2);
  });
});

describe('fetchWebBuildId', () => {
  it('đọc mã; HTTP lỗi hoặc thân sai thì trả null', async () => {
    const ok = jest.fn(async () => reply(200, { id: 'abc' }));
    await expect(fetchWebBuildId(ok as unknown as typeof fetch)).resolves.toBe('abc');
    expect(ok).toHaveBeenCalledWith('/api/web-build', expect.objectContaining({ cache: 'no-store' }));
    const bad = jest.fn(async () => reply(502, 'x'));
    await expect(fetchWebBuildId(bad as unknown as typeof fetch)).resolves.toBeNull();
    const blank = jest.fn(async () => reply(200, { id: '' }));
    await expect(fetchWebBuildId(blank as unknown as typeof fetch)).resolves.toBeNull();
  });
});

describe('dấu hiệu đang bận', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });
  it('chỉ ô soạn có chữ (không tính khoảng trắng) mới là bận', () => {
    document.body.innerHTML = '<textarea></textarea><textarea> </textarea>';
    expect(hasUnsentText()).toBe(false);
    document.body.querySelectorAll('textarea')[1].value = ' xin chào ';
    expect(hasUnsentText()).toBe(true);
  });
  it('holdReload giữ đến khi nhả, nhả hai lần không đếm lệch', () => {
    const release = holdReload();
    const other = holdReload();
    expect(isReloadHeld()).toBe(true);
    release();
    release();
    expect(isReloadHeld()).toBe(true);
    other();
    expect(isReloadHeld()).toBe(false);
  });
});

describe('useWebBuildReload', () => {
  const reload = reloadPage as jest.Mock;
  let fetchMock: jest.Mock;

  function Probe({ busy }: { busy?: () => boolean }) {
    useWebBuildReload(busy);
    return <textarea aria-label="soạn" />;
  }

  beforeEach(() => {
    jest.useFakeTimers();
    process.env.NEXT_PUBLIC_BUILD_ID = 'old';
    window.sessionStorage.clear();
    reload.mockClear();
    fetchMock = jest.fn(async () => reply(200, { id: 'new' }));
    (globalThis as { fetch: unknown }).fetch = fetchMock;
  });
  afterEach(() => {
    jest.useRealTimers();
    delete process.env.NEXT_PUBLIC_BUILD_ID;
  });

  it('sau 10 phút thấy mã khác và rảnh thì tải lại', async () => {
    render(<Probe />);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(BUILD_CHECK_INTERVAL_MS);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('đang có chữ trong ô soạn thì không tải lại, gõ xong/gửi xong thì tải lại ở lần thử sau', async () => {
    const view = render(<Probe />);
    const field = view.getByLabelText('soạn') as HTMLTextAreaElement;
    field.value = 'đang gõ dở';
    await act(async () => {
      await jest.advanceTimersByTimeAsync(BUILD_CHECK_INTERVAL_MS);
    });
    expect(reload).not.toHaveBeenCalled();
    field.value = '';
    await act(async () => {
      await jest.advanceTimersByTimeAsync(BUILD_RETRY_MS);
    });
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('đang trong cuộc gọi (isBusy) thì không tải lại', async () => {
    render(<Probe busy={() => true} />);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(BUILD_CHECK_INTERVAL_MS + BUILD_RETRY_MS * 3);
    });
    expect(reload).not.toHaveBeenCalled();
  });

  it('cửa sổ hiện lại thì kiểm ngay', async () => {
    render(<Probe />);
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await Promise.resolve();
    });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('máy chủ lỗi thì im lặng', async () => {
    fetchMock.mockRejectedValue(new Error('mất mạng'));
    render(<Probe />);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(BUILD_CHECK_INTERVAL_MS);
    });
    expect(reload).not.toHaveBeenCalled();
  });
});
