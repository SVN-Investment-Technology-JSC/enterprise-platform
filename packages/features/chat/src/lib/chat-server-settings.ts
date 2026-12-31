'use client';

import type { ChatSettings } from '@enterprise-platform/contracts-chat';
import { useSyncExternalStore } from 'react';
import { chatApi } from './chat-api';

/**
 * Cài đặt chat lưu ở máy chủ theo từng người ("Ẩn trạng thái đã xem", "Ẩn trạng thái hoạt động"). Khác cài đặt thông báo ở `desktop-notify` (lưu theo trình duyệt):
 * cái này đi theo tài khoản nên mọi thiết bị thấy như nhau; thiết bị khác đổi thì nhận `prefs.changed` và tải lại (`invalidateServerSettings`).
 */
export interface ServerSettingsState {
  readonly loaded: boolean;
  readonly settings: ChatSettings;
  /** Đang lưu một thay đổi. */
  readonly saving: boolean;
  /** Lỗi của lần tải/lưu gần nhất (tiếng Việt, hiện được). */
  readonly error: string | null;
}

const INITIAL: ServerSettingsState = { loaded: false, settings: { hideReadReceipts: false, hidePresence: false }, saving: false, error: null };
let state: ServerSettingsState = INITIAL;
let requested = false;
let version = 0;
const listeners = new Set<() => void>();

function set(next: Partial<ServerSettingsState>): void {
  state = { ...state, ...next };
  for (const listener of [...listeners]) listener();
}

/** Tải cài đặt từ máy chủ (bỏ qua kết quả cũ nếu trong lúc chờ đã có thay đổi mới hơn). */
export async function refreshServerSettings(): Promise<void> {
  requested = true;
  const mine = ++version;
  try {
    const settings = await chatApi.settings();
    // Máy chủ cũ chưa có `hidePresence`: coi là tắt.
    if (mine === version) set({ settings: { hideReadReceipts: Boolean(settings.hideReadReceipts), hidePresence: Boolean(settings.hidePresence) }, loaded: true, error: null });
  } catch (cause) {
    if (mine === version) set({ loaded: true, error: cause instanceof Error ? cause.message : 'Không tải được cài đặt chat.' });
  }
}

/** Thiết bị khác của mình vừa đổi cài đặt (tín hiệu `prefs.changed`): tải lại nếu đã từng cần tới. */
export function invalidateServerSettings(): void {
  if (requested) void refreshServerSettings();
}

/** Lưu ngay khi tích (chỉ gửi trường vừa đổi): hiện kết quả trước, lỗi thì trả lại giá trị cũ và báo lỗi. */
async function saveSetting(change: Partial<ChatSettings>): Promise<void> {
  const previous = state.settings;
  const mine = ++version;
  set({ settings: { ...previous, ...change }, saving: true, error: null });
  try {
    const saved = await chatApi.updateSettings(change);
    if (mine === version) set({ settings: { ...previous, ...change, ...saved }, saving: false });
    else set({ saving: false });
  } catch (cause) {
    if (mine === version) set({ settings: previous, saving: false, error: cause instanceof Error ? cause.message : 'Không lưu được cài đặt.' });
    else set({ saving: false });
  }
}

export function setHideReadReceipts(hideReadReceipts: boolean): Promise<void> {
  return saveSetting({ hideReadReceipts });
}

/** "Ẩn trạng thái hoạt động": đồng nghiệp và khách không thấy mình đang trực tuyến / lần cuối hoạt động. */
export function setHidePresence(hidePresence: boolean): Promise<void> {
  return saveSetting({ hidePresence });
}

export function useServerChatSettings(): ServerSettingsState {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => state,
    () => INITIAL,
  );
}

/** Chỉ dùng trong kiểm thử. */
export function resetServerSettings(): void {
  state = INITIAL;
  requested = false;
  version = 0;
  listeners.clear();
}
