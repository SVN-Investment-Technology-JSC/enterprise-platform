'use client';

import { toast } from '@enterprise-platform/shared-ui';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  configFromTabs,
  parseProjectTabConfig,
  resolveProjectTabs,
  type ProjectTabConfig,
  type ResolvedProjectTab,
} from '../project-list-tabs';
import {
  projectTabConfigPending,
  readProjectTabConfig,
  setProjectTabConfigPending,
  writeProjectTabConfig,
} from '../project-list-tabs-storage';
import { loadProjectTabSetting, saveProjectTabSetting } from '../workspace-api';

/** Kết quả đọc server: `missing` khi server chưa có kho tuỳ chọn (bản cũ, 404), `failed` khi không gọi được. */
type RemoteRead =
  | { readonly kind: 'ok'; readonly config: ProjectTabConfig | undefined }
  | { readonly kind: 'missing' }
  | { readonly kind: 'failed' };

const statusOf = (error: unknown): number | undefined => {
  const value = (error as { statusCode?: unknown } | null)?.statusCode;
  return typeof value === 'number' ? value : undefined;
};

async function readRemote(): Promise<RemoteRead> {
  try {
    const response = await loadProjectTabSetting();
    return { kind: 'ok', config: parseProjectTabConfig(response?.value ?? undefined) };
  } catch (error) {
    return statusOf(error) === 404 ? { kind: 'missing' } : { kind: 'failed' };
  }
}

async function writeRemote(config: ProjectTabConfig): Promise<boolean> {
  try {
    await saveProjectTabSetting(config);
    return true;
  } catch {
    return false;
  }
}

/**
 * Bộ tab của người dùng đang đăng nhập, ghép với bộ tab có sẵn hiện tại.
 *
 * Nơi lưu: server (kho tuỳ chọn riêng của người dùng, theo người dùng sang máy / trình duyệt / app khác), kèm bản sao
 * localStorage để vẽ ngay lúc vào trang. Vào trang: vẽ bản trên máy, đọc server rồi thay bằng bản server. Server chưa có
 * bản nào mà máy có (người đã tuỳ chỉnh trước khi có kho server) thì đẩy bản trên máy lên MỘT lần. Lưu: ghi máy ngay, gửi
 * server ở nền (lần lưu sau đè lần trước, gửi lần lượt); gửi không được thì đánh dấu để lần vào trang sau đẩy lại, chứ không
 * để mất. Server cũ chưa có kho (404) thì chỉ lưu trên máy như trước.
 *
 * Biết người dùng muộn (id đến sau lần dựng đầu) thì đọc lại đúng bản của người đó.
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

  /** Số lần người dùng đã lưu: kết quả đọc server về sau một lần lưu thì bỏ (bản vừa lưu mới hơn). */
  const revision = useRef(0);
  /** Server không có kho tuỳ chọn (bản cũ): khỏi gửi, khỏi báo lỗi mỗi lần lưu. */
  const serverMissing = useRef(false);
  /** Hàng gửi server: luôn gửi bản mới nhất, lần lượt từng lần. */
  const outbox = useRef<{ running: boolean; next?: { userId: string; config: ProjectTabConfig } }>({ running: false });

  const flush = useCallback(async () => {
    const box = outbox.current;
    if (box.running) return;
    box.running = true;
    try {
      while (box.next) {
        const { userId: owner, config } = box.next;
        box.next = undefined;
        const ok = await writeRemote(config);
        // Còn bản mới hơn đang chờ thì dấu "chưa lên server" giữ nguyên tới khi bản đó lên.
        if (box.next) continue;
        if (ok) {
          setProjectTabConfigPending(owner, false);
        } else {
          setProjectTabConfigPending(owner, true);
          toast.error('Chưa lưu được tab lên máy chủ. Tab vẫn giữ trên máy này và sẽ gửi lại sau.');
        }
      }
    } finally {
      box.running = false;
    }
  }, []);

  const push = useCallback(
    (owner: string, config: ProjectTabConfig) => {
      setProjectTabConfigPending(owner, true);
      outbox.current.next = { userId: owner, config };
      void flush();
    },
    [flush],
  );

  useEffect(() => {
    if (!userId) return undefined;
    let cancelled = false;
    const startedAt = revision.current;
    serverMissing.current = false;
    void (async () => {
      const remote = await readRemote();
      if (cancelled) return;
      if (remote.kind === 'missing') {
        serverMissing.current = true;
        return;
      }
      // Lỗi mạng, hoặc người dùng vừa lưu trong lúc đang đọc (bản vừa lưu mới hơn và đã vào hàng gửi): giữ bản trên máy.
      if (remote.kind === 'failed' || revision.current !== startedAt) return;
      const local = readProjectTabConfig(userId);
      // Máy này còn bản chưa lên server (lưu lúc mất mạng), hoặc server chưa có bản nào: bản trên máy là bản mới nhất.
      if (local && (projectTabConfigPending(userId) || !remote.config)) {
        push(userId, local);
        return;
      }
      if (remote.config) {
        writeProjectTabConfig(userId, remote.config);
        setState({ userId, config: remote.config });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [userId, push]);

  const tabs = useMemo(() => resolveProjectTabs(current.config), [current.config]);
  const save = useCallback(
    (next: readonly ResolvedProjectTab[]) => {
      const config = configFromTabs(next);
      revision.current += 1;
      writeProjectTabConfig(userId, config);
      setState({ userId, config });
      if (userId && !serverMissing.current) push(userId, config);
    },
    [userId, push],
  );
  return { tabs, save };
}
