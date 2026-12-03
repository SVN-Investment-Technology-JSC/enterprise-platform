/** @jest-environment jsdom */
import { act, renderHook } from '@testing-library/react';
import { canGoBackNow, goBack, useCanGoBack } from './use-can-go-back';

type Entry = { url: string };
function fakeNavigation(entries: Entry[], index: number) {
  const listeners = new Set<() => void>();
  const nav = {
    entries: () => entries,
    currentEntry: { index },
    get canGoBack() {
      return nav.currentEntry.index > 0;
    },
    addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
    fire: () => listeners.forEach((listener) => listener()),
  };
  (window as unknown as { navigation: unknown }).navigation = nav;
  return nav;
}

afterEach(() => {
  delete (window as unknown as { navigation?: unknown }).navigation;
});

describe('canGoBackNow', () => {
  it('không có trang trước (tab mới mở) thì false', () => {
    fakeNavigation([{ url: 'http://localhost/dashboard' }], 0);
    expect(canGoBackNow()).toBe(false);
  });

  it('có trang trước cùng hệ thống thì true', () => {
    fakeNavigation([{ url: 'http://localhost/modules/hrm' }, { url: 'http://localhost/modules/workspace' }], 1);
    expect(canGoBackNow()).toBe(true);
  });

  it('trang trước là trang đăng nhập (/) thì false', () => {
    fakeNavigation([{ url: 'http://localhost/' }, { url: 'http://localhost/dashboard' }], 1);
    expect(canGoBackNow()).toBe(false);
  });

  it('không có Navigation API thì dựa vào history.length', () => {
    expect(typeof window.history.length).toBe('number');
    expect(canGoBackNow()).toBe(window.history.length > 1);
  });
});

describe('useCanGoBack', () => {
  it('cập nhật khi mục điều hướng hiện tại đổi', () => {
    const nav = fakeNavigation([{ url: 'http://localhost/a' }, { url: 'http://localhost/b' }], 0);
    const { result } = renderHook(() => useCanGoBack());
    expect(result.current).toBe(false);
    act(() => {
      nav.currentEntry.index = 1;
      nav.fire();
    });
    expect(result.current).toBe(true);
  });
});

describe('goBack', () => {
  it('có trang trước thì gọi history.back', () => {
    fakeNavigation([{ url: 'http://localhost/a' }, { url: 'http://localhost/b' }], 1);
    const back = jest.spyOn(window.history, 'back').mockImplementation(() => undefined);
    goBack('/dashboard');
    expect(back).toHaveBeenCalledTimes(1);
    back.mockRestore();
  });
});
