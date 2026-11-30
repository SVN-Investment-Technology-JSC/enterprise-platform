'use client';

import type {
  DirectoryOrgNode,
  DirectoryPerson,
  DirectoryResponse,
} from '@enterprise-platform/contracts-workspace';
import { useEffect, useMemo, useState } from 'react';
import * as api from '../workspace-api';

/**
 * Một lần tải danh bạ cho cả trang.
 *
 * Nhiều thành phần cùng cần tên người (cây, hộp thoại, chat, báo cáo); mỗi
 * cái tự gọi API là vài lượt thừa cho cùng một dữ liệu đổi rất chậm. Lời hứa
 * được giữ ở cấp module; lỗi thì xoá đi để lần mở sau thử lại.
 */
let pending: Promise<DirectoryResponse> | undefined;

function loadOnce(): Promise<DirectoryResponse> {
  pending ??= api.loadDirectory().catch(() => {
    pending = undefined;
    return { people: [], degraded: true };
  });
  return pending;
}

/** Đuôi tên người đã nghỉ (tài khoản bị khoá) trên dữ liệu cũ. */
const FORMER_SUFFIX = '(đã nghỉ)';

export interface DirectoryView {
  readonly people: readonly DirectoryPerson[];
  /** Cây cơ cấu (đơn vị, chức danh) trả phẳng; rỗng khi server chưa trả. */
  readonly orgNodes: readonly DirectoryOrgNode[];
  readonly degraded: boolean;
  /** Đã có kết quả từ server (kể cả rỗng); trước đó danh sách rỗng chưa có nghĩa gì. */
  readonly loaded: boolean;
  /**
   * Tên hiển thị; người đã nghỉ hiện kèm "(đã nghỉ)"; không có ở đâu thì rơi về chính userId.
   * Người đã nghỉ chỉ có ở đây: `people` và `find` vẫn chỉ gồm người đang làm.
   */
  readonly nameOf: (userId: string | undefined) => string;
  readonly find: (userId: string) => DirectoryPerson | undefined;
}

export function useDirectory(): DirectoryView {
  const [snapshot, setSnapshot] = useState<DirectoryResponse>();

  useEffect(() => {
    let alive = true;
    void loadOnce().then((value) => {
      if (alive) setSnapshot(value);
    });
    return () => {
      alive = false;
    };
  }, []);

  return useMemo(() => {
    const people = snapshot?.people ?? [];
    const byId = new Map(people.map((person) => [person.userId, person]));
    const former = new Map(
      (snapshot?.formerPeople ?? []).map((person) => [person.userId, person.displayName?.trim()]),
    );
    const formerName = (userId: string) => {
      const name = former.get(userId);
      return name ? `${name} ${FORMER_SUFFIX}` : undefined;
    };
    return {
      people,
      orgNodes: snapshot?.orgNodes ?? [],
      degraded: snapshot?.degraded ?? false,
      loaded: snapshot !== undefined,
      nameOf: (userId) =>
        userId ? byId.get(userId)?.displayName?.trim() || formerName(userId) || userId : '—',
      find: (userId) => byId.get(userId),
    };
  }, [snapshot]);
}
