'use client';

import type { ChatPerson, PeopleOrganization } from '@enterprise-platform/contracts-chat';
import { buildPeopleIndex, type PeopleIndex } from '@enterprise-platform/shared-ui';
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { chatApi } from './chat-api';

/**
 * Danh bạ người dùng của công ty, dùng chung cho cả trang (ảnh đại diện ở mọi nơi, khung chat, gợi ý nhắc tên).
 * Chỉ tải một lần mỗi trang và làm mới định kỳ; mọi component đọc cùng một bản, không ai tự gọi API riêng.
 */
interface DirectoryState {
  readonly people: readonly ChatPerson[];
  readonly byId: ReadonlyMap<string, ChatPerson>;
  readonly loaded: boolean;
}

const REFRESH_MS = 5 * 60_000;
const EMPTY: DirectoryState = { people: [], byId: new Map(), loaded: false };

let state: DirectoryState = EMPTY;
let loading: Promise<void> | undefined;
let loadedAt = 0;
const listeners = new Set<() => void>();

function publish(next: DirectoryState): void {
  state = next;
  for (const listener of [...listeners]) listener();
}

function index(people: readonly ChatPerson[]): DirectoryState {
  return { people, byId: new Map(people.map((person) => [person.id.toLowerCase(), person])), loaded: true };
}

/** Tải danh bạ nếu chưa có hoặc đã cũ; nhiều nơi gọi cùng lúc chỉ tạo một lời gọi. */
export function ensurePeople(force = false): Promise<void> {
  if (!force && state.loaded && Date.now() - loadedAt < REFRESH_MS) return Promise.resolve();
  loading ??= chatApi
    .people()
    .then((directory) => {
      if (!Array.isArray(directory?.people)) throw new Error('Danh bạ không hợp lệ.');
      loadedAt = Date.now();
      publish(index(directory.people));
    })
    .catch(() => {
      // Không tải được (mất mạng, phiên hết hạn): giữ bản cũ, ảnh đại diện hiện chữ viết tắt.
      if (!state.loaded) publish({ ...EMPTY, loaded: false });
    })
    .finally(() => {
      loading = undefined;
    });
  return loading;
}

/** Cập nhật ngay phiên bản ảnh của một người (sau khi chính mình đổi ảnh), không chờ lần tải lại. */
export function setPersonAvatarVersion(userId: string, avatarVersion: number | null): void {
  const key = userId.toLowerCase();
  const current = state.byId.get(key);
  if (!current) return;
  publish(index(state.people.map((person) => (person.id.toLowerCase() === key ? { ...person, avatarVersion } : person))));
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function usePeople(): DirectoryState {
  const snapshot = useSyncExternalStore(subscribe, () => state, () => EMPTY);
  useEffect(() => {
    void ensurePeople();
  }, []);
  return snapshot;
}

export function usePerson(userId: string | null | undefined): ChatPerson | undefined {
  const { byId } = usePeople();
  return userId ? byId.get(userId.toLowerCase()) : undefined;
}

/** Dùng trong test để bắt đầu từ danh bạ trống. */
export function resetPeopleForTest(people?: readonly ChatPerson[]): void {
  loading = undefined;
  loadedAt = people ? Date.now() : 0;
  publish(people ? index(people) : EMPTY);
}

/* ------------------------- Sơ đồ tổ chức (chọn theo phòng ban) ------------------------- */

/**
 * Sơ đồ tổ chức (đơn vị và chức danh) cho bộ chọn thành viên theo phòng ban. Chỉ tải khi một bộ chọn cần (mở tab "Theo phòng
 * ban" hoặc xem thành viên theo phòng ban), một lần cho cả trang và dùng chung với danh bạ người ở trên; làm mới theo nhịp
 * như danh bạ.
 */
export interface OrganizationState {
  readonly data: PeopleOrganization | null;
  readonly status: 'idle' | 'loading' | 'ready' | 'error';
}

const ORG_IDLE: OrganizationState = { data: null, status: 'idle' };
let org: OrganizationState = ORG_IDLE;
let orgLoading: Promise<void> | undefined;
let orgLoadedAt = 0;
const orgListeners = new Set<() => void>();

function publishOrg(next: OrganizationState): void {
  org = next;
  for (const listener of [...orgListeners]) listener();
}

export function ensureOrganization(force = false): Promise<void> {
  if (!force && org.status === 'ready' && Date.now() - orgLoadedAt < REFRESH_MS) return Promise.resolve();
  if (!orgLoading) {
    if (org.status !== 'ready') publishOrg({ data: org.data, status: 'loading' });
    orgLoading = chatApi
      .organization()
      .then((data) => {
        if (!Array.isArray(data?.units) || !Array.isArray(data?.placements)) throw new Error('Sơ đồ tổ chức không hợp lệ.');
        orgLoadedAt = Date.now();
        publishOrg({ data, status: 'ready' });
      })
      .catch(() => publishOrg({ data: org.data, status: org.data ? 'ready' : 'error' }))
      .finally(() => {
        orgLoading = undefined;
      });
  }
  return orgLoading;
}

function subscribeOrg(listener: () => void): () => void {
  orgListeners.add(listener);
  return () => orgListeners.delete(listener);
}

/** Sơ đồ tổ chức; `enabled` mới bắt đầu tải (bộ chọn chỉ tải khi người dùng mở tab phòng ban). */
export function useOrganization(enabled: boolean): OrganizationState {
  const snapshot = useSyncExternalStore(subscribeOrg, () => org, () => ORG_IDLE);
  useEffect(() => {
    if (enabled) void ensureOrganization();
  }, [enabled]);
  return snapshot;
}

/**
 * Cây phòng ban dựng từ danh bạ người (tên, người đang hoạt động) cộng sơ đồ tổ chức (đơn vị, chức danh). Dựng một lần mỗi
 * khi dữ liệu đổi. Id người viết thường để khớp với tập id thành viên nơi khác. `omit` bỏ những người không chọn được
 * (chính mình). Null khi chưa có sơ đồ.
 */
export function useOrganizationIndex(enabled: boolean, omit?: ReadonlySet<string>): { index: PeopleIndex | null; status: OrganizationState['status'] } {
  const { people } = usePeople();
  const { data, status } = useOrganization(enabled);
  const index = useMemo(() => {
    if (!data) return null;
    const placement = new Map(data.placements.map((entry) => [entry.userId.toLowerCase(), entry]));
    return buildPeopleIndex({
      units: data.units,
      people: people
        .filter((person) => !omit?.has(person.id.toLowerCase()))
        .map((person) => {
          const where = placement.get(person.id.toLowerCase());
          return { userId: person.id.toLowerCase(), name: person.fullName, positionName: where?.positionName ?? null, unitId: where?.unitId ?? null };
        }),
    });
  }, [data, people, omit]);
  return { index, status };
}

/** Dùng trong test để bắt đầu từ sơ đồ trống. */
export function resetOrganizationForTest(data?: PeopleOrganization): void {
  orgLoading = undefined;
  orgLoadedAt = data ? Date.now() : 0;
  publishOrg(data ? { data, status: 'ready' } : ORG_IDLE);
}
