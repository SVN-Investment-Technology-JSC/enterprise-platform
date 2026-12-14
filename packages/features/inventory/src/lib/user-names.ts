'use client';

import { authFetch } from '@enterprise-platform/shared-ui';
import { useCallback, useEffect, useState } from 'react';

/** Bản ghi kho chỉ lưu id người dùng (`created_by`); tên thật lấy từ danh bạ Workspace và danh sách tên của nền tảng. */
type NameMap = ReadonlyMap<string, string>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NONE: NameMap = new Map();

export interface DirectoryPerson {
  readonly userId: string;
  readonly name: string;
}

interface Directory {
  readonly names: NameMap;
  readonly people: readonly DirectoryPerson[];
}

let pending: Promise<Directory | undefined> | undefined;

interface RawPerson {
  readonly userId?: string;
  readonly displayName?: string;
  readonly name?: string;
}

/** Đọc một danh bạ; lỗi (không có quyền, module chưa bật, mạng) thì rỗng để nguồn khác bù. */
async function fetchPeople(path: string): Promise<readonly RawPerson[] | undefined> {
  try {
    const response = await authFetch(path);
    if (!response.ok) return undefined;
    const body = (await response.json()) as { people?: readonly RawPerson[] };
    return body.people ?? [];
  } catch {
    return undefined;
  }
}

function loadDirectory(): Promise<Directory | undefined> {
  pending ??= (async () => {
    // Danh bạ Workspace (người trong sơ đồ tổ chức, dùng để chọn người nhận) và danh sách tên tối thiểu của nền tảng
    // (mọi người dùng, ai cũng đọc được): tenant chưa bật Workspace hoặc chưa dựng sơ đồ tổ chức vẫn ra tên.
    const [workspace, platform] = await Promise.all([
      fetchPeople('/api/workspace/v1/directory'),
      fetchPeople('/api/platform/v1/user-names'),
    ]);
    if (!workspace && !platform) {
      pending = undefined;
      return undefined;
    }
    const names = new Map<string, string>();
    const people: DirectoryPerson[] = [];
    for (const person of workspace ?? []) {
      const name = (person.displayName || person.name || '').trim();
      if (person.userId && name) {
        names.set(person.userId, name);
        people.push({ userId: person.userId, name });
      }
    }
    for (const person of platform ?? []) {
      const name = (person.displayName || person.name || '').trim();
      if (!person.userId || !name || names.has(person.userId)) continue;
      names.set(person.userId, name);
      // Người đã nghỉ chỉ để tra tên; người chưa xếp vào sơ đồ vẫn chọn được làm người nhận.
      if (!(person as { inactive?: boolean }).inactive) people.push({ userId: person.userId, name });
    }
    people.sort((a, b) => a.name.localeCompare(b.name, 'vi'));
    return { names: names as NameMap, people };
  })();
  return pending;
}

/**
 * Danh bạ id người dùng → tên hiển thị, nạp một lần cho cả phiên từ Workspace và từ danh sách tên tối thiểu của nền
 * tảng. Lỗi cả hai (mạng) thì trả danh bạ rỗng và lần sau thử lại.
 */
export async function loadUserNames(): Promise<NameMap> {
  return (await loadDirectory())?.names ?? NONE;
}

/** Danh sách nhân viên (theo tên) để chọn người nhận; lỗi thì ném để màn báo "không tải được danh sách". */
export async function loadDirectoryPeople(): Promise<readonly DirectoryPerson[]> {
  const directory = await loadDirectory();
  if (!directory) throw new Error('Không tải được danh sách nhân viên.');
  return directory.people;
}

/** Xoá bộ nhớ đệm; dùng cho test. */
export function resetUserNamesForTest(): void {
  pending = undefined;
}

/** Nhãn khi id người dùng không nằm trong danh bạ nào (tài khoản đã xoá): không để lộ mã. */
export const UNKNOWN_USER_LABEL = 'Người dùng khác';

/**
 * Tên để hiện cho một giá trị `created_by`: tên trong danh bạ nếu có; dữ liệu cũ lưu thẳng tên thì giữ nguyên;
 * id không tra được thì "Người dùng khác" (không hiện mã). `resolved` false là danh bạ chưa nạp xong: hiện "…".
 */
export function userLabel(names: NameMap, id: string | undefined, empty = '—', resolved = true): string {
  const value = (id ?? '').trim();
  if (!value) return empty;
  const name = names.get(value);
  if (name) return name;
  if (!UUID.test(value)) return value;
  return resolved ? UNKNOWN_USER_LABEL : '…';
}

/** Hàm đổi id người dùng sang tên; trong lúc danh bạ chưa nạp xong hiện "…" rồi tự cập nhật. */
export function useUserLabel(): (id: string | undefined, empty?: string) => string {
  const [state, setState] = useState<{ names: NameMap; resolved: boolean }>({ names: NONE, resolved: false });
  useEffect(() => {
    let cancelled = false;
    void loadUserNames().then((loaded) => {
      if (!cancelled) setState({ names: loaded, resolved: true });
    });
    return () => {
      cancelled = true;
    };
  }, []);
  return useCallback((id, empty) => userLabel(state.names, id, empty, state.resolved), [state]);
}
