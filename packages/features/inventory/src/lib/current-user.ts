'use client';

import { useEffect, useState } from 'react';
import { loadCurrentUserId } from './inventory-api';

let pending: Promise<string | undefined> | undefined;

/** Id người đang đăng nhập, đọc một lần cho cả phiên (đọc lỗi thì lần sau đọc lại). */
export function currentUserId(): Promise<string | undefined> {
  pending ??= loadCurrentUserId().then((id) => {
    if (!id) pending = undefined;
    return id;
  });
  return pending;
}

/** Id người đang đăng nhập; chỉ để ẩn hiện nút, server vẫn kiểm quyền. */
export function useCurrentUserId(): string | undefined {
  const [userId, setUserId] = useState<string>();
  useEffect(() => {
    let alive = true;
    void currentUserId().then((id) => {
      if (alive) setUserId(id);
    });
    return () => {
      alive = false;
    };
  }, []);
  return userId;
}
