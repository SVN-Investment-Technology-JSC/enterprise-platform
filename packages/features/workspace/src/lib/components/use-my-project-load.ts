'use client';

import { useEffect, useState } from 'react';
import { workLoadByProject, type ProjectWorkLoad } from '../project-list-tabs';
import * as api from '../workspace-api';

/** Bản mới nhất theo người dùng, để quay lại trang danh sách (sau khi mở một dự án) có ngay số liệu rồi làm mới ngầm. */
const latest = new Map<string, ReadonlyMap<string, ProjectWorkLoad>>();
const keyOf = (userId: string | undefined) => userId ?? '';

/**
 * Số việc còn mở của người xem theo dự án, cho các tab "Bạn thực hiện" và "Chờ bạn thực hiện". Một lần gọi nhẹ chạy song song
 * với việc tải danh sách, không chặn nó. Chưa về hay lỗi thì `undefined`: hai tab đó chưa đếm, các tab khác không bị ảnh hưởng.
 * `refreshKey` đổi (vd người dùng bấm Tải lại) thì gọi lại.
 */
export function useMyProjectLoad(userId: string | undefined, refreshKey: number): ReadonlyMap<string, ProjectWorkLoad> | undefined {
  const key = keyOf(userId);
  const [load, setLoad] = useState(() => latest.get(key));

  useEffect(() => {
    let alive = true;
    setLoad(latest.get(key));
    void (async () => {
      try {
        const result = await api.loadMyWorkProjectLoad();
        const map = workLoadByProject(result.items);
        latest.set(key, map);
        if (alive) setLoad(map);
      } catch {
        // Không tải được: giữ bản cũ (nếu có); các tab không phụ thuộc vào đây vẫn dùng bình thường.
      }
    })();
    return () => {
      alive = false;
    };
  }, [key, refreshKey]);

  return load;
}

/** Chỉ để kiểm thử: xoá bản đã nhớ. */
export function resetMyProjectLoadForTests(): void {
  latest.clear();
}
