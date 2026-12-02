/** @jest-environment jsdom */
import { CHAT_EDIT_WINDOW_MINUTES } from '@enterprise-platform/contracts-workspace';
import { act, renderHook } from '@testing-library/react';
import { useChatEditWindow } from './use-chat-edit-window';

describe('useChatEditWindow', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-02T09:00:00.000Z'));
  });
  afterEach(() => jest.useRealTimers());

  const sentMinutesAgo = (minutes: number) => ({ createdAt: new Date(Date.now() - minutes * 60_000).toISOString() });

  it('đang trong cửa sổ thì mở, và tự đóng đúng lúc hết hạn (không cần vẽ lại)', () => {
    const message = sentMinutesAgo(CHAT_EDIT_WINDOW_MINUTES - 2);
    const { result } = renderHook(() => useChatEditWindow(message, true));
    expect(result.current).toBe(true);
    act(() => {
      jest.advanceTimersByTime(60_000);
    });
    expect(result.current).toBe(true);
    act(() => {
      jest.advanceTimersByTime(61_000);
    });
    expect(result.current).toBe(false);
  });

  it('tin đã quá cửa sổ từ đầu thì đóng ngay', () => {
    const message = sentMinutesAgo(CHAT_EDIT_WINDOW_MINUTES + 5);
    const { result } = renderHook(() => useChatEditWindow(message, true));
    expect(result.current).toBe(false);
  });

  it('không phải tin của mình (active = false) thì luôn đóng và không hẹn giờ', () => {
    const message = sentMinutesAgo(1);
    const { result } = renderHook(() => useChatEditWindow(message, false));
    expect(result.current).toBe(false);
    expect(jest.getTimerCount()).toBe(0);
  });
});
