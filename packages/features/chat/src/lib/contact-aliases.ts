'use client';

import { useEffect, useSyncExternalStore } from 'react';
import { chatAliasApi } from './chat-alias-api';

/**
 * Tên gợi nhớ của chính mình cho từng đồng nghiệp (chỉ mình thấy). Dùng chung cho cả trang như danh bạ: tải một lần, làm mới
 * khi máy chủ báo `prefs.changed` (thiết bị khác của mình vừa đổi). Chỉ dùng ở chat 1-1 và danh sách người; tên người gửi trong
 * nhóm, tag @ và thông báo vẫn là tên thật.
 */
interface AliasState {
  readonly byId: ReadonlyMap<string, string>;
  readonly loaded: boolean;
}

const EMPTY: AliasState = { byId: new Map(), loaded: false };
let state: AliasState = EMPTY;
let loading: Promise<void> | undefined;
const listeners = new Set<() => void>();

function publish(next: AliasState): void {
  state = next;
  for (const listener of [...listeners]) listener();
}

/** Tải tên gợi nhớ nếu chưa có (hoặc `force`); nhiều nơi gọi cùng lúc chỉ tạo một lời gọi. Lỗi thì giữ bản cũ. */
export function ensureAliases(force = false): Promise<void> {
  if (!force && state.loaded) return Promise.resolve();
  loading ??= chatAliasApi
    .list()
    .then((list) => {
      if (!Array.isArray(list?.aliases)) throw new Error('Danh sách tên gợi nhớ không hợp lệ.');
      publish({ byId: new Map(list.aliases.map((item) => [item.userId.toLowerCase(), item.alias])), loaded: true });
    })
    .catch(() => {
      if (!state.loaded) publish({ byId: state.byId, loaded: false });
    })
    .finally(() => {
      loading = undefined;
    });
  return loading;
}

/** Đặt (hoặc xoá khi rỗng/null) tên gợi nhớ: cập nhật ngay, máy chủ từ chối thì hoàn lại và ném lỗi cho hộp thoại hiện. */
export async function saveAlias(userId: string, alias: string | null): Promise<void> {
  const key = userId.toLowerCase();
  const clean = alias?.replace(/\s+/g, ' ').trim() || null;
  const before = state;
  const next = new Map(state.byId);
  if (clean) next.set(key, clean);
  else next.delete(key);
  publish({ byId: next, loaded: true });
  try {
    const result = await chatAliasApi.set(userId, clean);
    const confirmed = new Map(state.byId);
    if (result.alias) confirmed.set(key, result.alias);
    else confirmed.delete(key);
    publish({ byId: confirmed, loaded: true });
  } catch (cause) {
    publish(before);
    throw cause;
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useContactAliases(): AliasState {
  const snapshot = useSyncExternalStore(subscribe, () => state, () => EMPTY);
  useEffect(() => {
    void ensureAliases();
  }, []);
  return snapshot;
}

/** Tên gợi nhớ của một người (null khi chưa đặt). */
export function useContactAlias(userId: string | null | undefined): string | null {
  const { byId } = useContactAliases();
  return userId ? (byId.get(userId.toLowerCase()) ?? null) : null;
}

/** Tên hiển thị trong chat 1-1: tên gợi nhớ nếu có, không thì tên thật. */
export function directDisplayName(alias: string | null | undefined, realName: string): string {
  return alias || realName;
}

/** Khớp từ khoá tìm kiếm (đã bỏ dấu) với tên thật hoặc tên gợi nhớ. */
export function matchesAlias(alias: string | null | undefined, needle: string, fold: (text: string) => string): boolean {
  return Boolean(alias) && fold(alias as string).includes(needle);
}

/** Dùng trong test để bắt đầu từ trạng thái đã biết. */
export function resetAliasesForTest(aliases?: Readonly<Record<string, string>>): void {
  loading = undefined;
  publish(aliases ? { byId: new Map(Object.entries(aliases).map(([id, alias]) => [id.toLowerCase(), alias])), loaded: true } : EMPTY);
}
