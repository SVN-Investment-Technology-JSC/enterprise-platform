'use client';

import { useCallback, useMemo, useState } from 'react';
import { configFromTabs, resolveProjectTabs, type ProjectTabConfig, type ResolvedProjectTab } from '../project-list-tabs';
import { readProjectTabConfig, writeProjectTabConfig } from '../project-list-tabs-storage';

/**
 * Bộ tab của người dùng đang đăng nhập: đọc từ localStorage theo id người dùng, ghép với bộ tab có sẵn hiện tại. Biết người
 * dùng muộn (id đến sau lần dựng đầu) thì đọc lại đúng bản của người đó.
 */
export function useProjectTabConfig(userId: string | undefined): {
  /** Mọi tab theo thứ tự của người dùng (cả tab đang tắt). */
  readonly tabs: readonly ResolvedProjectTab[];
  readonly save: (next: readonly ResolvedProjectTab[]) => void;
} {
  const [state, setState] = useState<{ userId: string | undefined; config: ProjectTabConfig | undefined }>(() => ({
    userId,
    config: readProjectTabConfig(userId),
  }));
  // Đổi người dùng thì đọc bản của người mới ngay trong lần dựng này (không để lộ bản của người trước dù một nhịp).
  let current = state;
  if (state.userId !== userId) {
    current = { userId, config: readProjectTabConfig(userId) };
    setState(current);
  }
  const tabs = useMemo(() => resolveProjectTabs(current.config), [current.config]);
  const save = useCallback(
    (next: readonly ResolvedProjectTab[]) => {
      const config = configFromTabs(next);
      writeProjectTabConfig(userId, config);
      setState({ userId, config });
    },
    [userId],
  );
  return { tabs, save };
}
