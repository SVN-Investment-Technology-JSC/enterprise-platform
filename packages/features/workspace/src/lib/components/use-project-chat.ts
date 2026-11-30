'use client';

import {
  CHAT_UNREAD_POLL_MS,
  type ProjectPermission,
  type UnreadSummary,
} from '@enterprise-platform/contracts-workspace';
import { useRealtimeEvent, type WorkspaceChatSignal } from '@enterprise-platform/shared-ui';
import { startTransition, useCallback, useEffect, useRef, useState } from 'react';
import { sameUnread } from '../chat.model';
import * as api from '../workspace-api';

/**
 * Phần trao đổi dùng chung cho trang chi tiết dự án và khung xem nhanh dự án: số tin chưa đọc của dự án (cập nhật theo
 * tín hiệu realtime) và quyền nhắn tin (kể cả dự án đã lưu trữ).
 */

/**
 * Tin chưa đọc của một dự án. Cập nhật ngay khi có tín hiệu realtime của dự án đó; nhịp hỏi lại định kỳ chỉ là lưới an
 * toàn khi mất kết nối hoặc broker chậm. `projectId` rỗng thì không hỏi gì.
 */
export function useProjectUnread(projectId: string | undefined): {
  readonly unread?: UnreadSummary;
  /** Hỏi lại ngay (vd. vừa gửi tin hay vừa đọc một luồng). */
  readonly refresh: () => Promise<void>;
} {
  const [unread, setUnread] = useState<UnreadSummary>();
  const current = useRef(projectId);
  current.current = projectId;

  const load = useCallback(async (id: string) => {
    try {
      const next = await api.loadUnread(id);
      if (current.current !== id) return;
      // Không gán lại khi không đổi (khỏi vẽ lại cả bảng), và nếu có đổi thì đánh dấu là cập
      // nhật không khẩn cấp để không chặn khung hình ngay lúc ngăn Trao đổi đang trượt vào.
      startTransition(() => setUnread((value) => (sameUnread(value, next) ? value : next)));
    } catch {
      // Chấm đỏ là phụ trợ: hỏng thì bỏ qua, không phá cả màn hình.
      if (current.current === id) setUnread(undefined);
    }
  }, []);

  useEffect(() => {
    if (!projectId) return undefined;
    void load(projectId);
    const timer = setInterval(() => void load(projectId), CHAT_UNREAD_POLL_MS);
    return () => clearInterval(timer);
  }, [projectId, load]);

  // Nhiều tín hiệu dồn trong chốc lát chỉ cần một lần hỏi lại.
  const debounce = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const schedule = useCallback(
    (id: string) => {
      clearTimeout(debounce.current);
      debounce.current = setTimeout(() => void load(id), 300);
    },
    [load],
  );
  useEffect(() => () => clearTimeout(debounce.current), []);
  useRealtimeEvent(
    'workspace.chat.changed',
    (event) => {
      const signal = event.data as Partial<WorkspaceChatSignal> | undefined;
      if (projectId && signal?.projectId === projectId) schedule(projectId);
    },
    (connected) => {
      // Nối lại: có thể đã lỡ tín hiệu trong lúc mất kết nối.
      if (connected && projectId) schedule(projectId);
    },
  );

  const refresh = useCallback(async () => {
    if (current.current) await load(current.current);
  }, [load]);

  return { unread, refresh };
}

/** Lời báo khi dự án đã lưu trữ và tenant chưa cho nhắn tin trong dự án lưu trữ. */
export const ARCHIVED_CHAT_NOTE =
  'Dự án đã lưu trữ nên không nhắn tin được. Quản trị viên có thể bật nhắn tin trong Cài đặt, mục Cấu hình chung.';

/**
 * Được nhắn tin trong trao đổi của dự án không. Dự án đang làm: theo quyền ghi. Dự án đã lưu trữ: chỉ khi tenant cho
 * nhắn trong dự án lưu trữ (Cấu hình chung) và người xem có quyền ghi được cấp.
 */
export function useProjectChatWrite(input: {
  readonly archived: boolean;
  readonly canWrite: boolean;
  readonly granted: ReadonlySet<ProjectPermission>;
}): { readonly canWrite: boolean; readonly readOnlyNote?: string } {
  const { archived, canWrite, granted } = input;
  /** Tenant chọn vẫn cho nhắn trong dự án đã lưu trữ (Cấu hình chung); mặc định chặn. */
  const [archivedAllowed, setArchivedAllowed] = useState(false);
  useEffect(() => {
    if (!archived) return undefined;
    let alive = true;
    api
      .loadProjectArchiveSettings()
      .then((settings) => {
        if (alive) setArchivedAllowed(settings.chatOnArchived === 'allow');
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [archived]);
  const chatCanWrite = archived
    ? archivedAllowed && (granted.has('project.update_all') || granted.has('project.update_related'))
    : canWrite;
  return {
    canWrite: chatCanWrite,
    readOnlyNote: archived && !chatCanWrite && !archivedAllowed ? ARCHIVED_CHAT_NOTE : undefined,
  };
}

/**
 * Ẩn nút trao đổi nổi của khung ứng dụng khi `active` (cùng cơ chế ngăn kéo Trao đổi dùng): nút nằm đúng góc của ô soạn
 * tin / nút Gửi và che mất nó.
 */
export function useHideChatLauncher(active: boolean): void {
  useEffect(() => {
    if (!active) return undefined;
    document.body.setAttribute('data-side-drawer', 'open');
    return () => document.body.removeAttribute('data-side-drawer');
  }, [active]);
}
