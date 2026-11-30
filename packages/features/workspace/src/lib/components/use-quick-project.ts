'use client';

import { useCallback, useEffect, useState } from 'react';

/** Tham số trên đường dẫn giữ dự án đang mở trong khung xem nhanh: tải lại trang hay gửi link vẫn mở đúng dự án đó. */
export const QUICK_PROJECT_PARAM = 'quick';

/** Bề rộng khung xem nhanh người dùng kéo lần trước (lưu theo trình duyệt). */
export const QUICK_PANEL_WIDTH_KEY = 'workspace.projects-quick-panel.width';
export const QUICK_PANEL_DEFAULT_WIDTH = 560;
export const QUICK_PANEL_MIN_WIDTH = 380;
export const QUICK_PANEL_MAX_WIDTH = 1100;

/** Dưới bề ngang này khung không chia đôi với danh sách mà phủ lên như ngăn kéo. */
export const QUICK_PANEL_NARROW_QUERY = '(max-width: 1099.98px)';

/** Id dự án hợp lệ trên đường dẫn: chỉ chữ, số, gạch; chuỗi lạ (dán bậy, chèn ký tự) bị bỏ qua. */
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Đọc `?quick=` từ đường dẫn hiện tại; không có hoặc không hợp lệ thì `undefined`. */
export function readQuickProject(): string | undefined {
  try {
    const value = new URLSearchParams(window.location.search).get(QUICK_PROJECT_PARAM) ?? undefined;
    return value && SAFE_ID.test(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** Ghi (hoặc bỏ) `?quick=` mà không thêm mục lịch sử: chọn qua lại nhiều dự án không làm nút Back phải bấm nhiều lần. */
function writeQuickProject(projectId: string | undefined): void {
  try {
    const url = new URL(window.location.href);
    if (projectId) url.searchParams.set(QUICK_PROJECT_PARAM, projectId);
    else url.searchParams.delete(QUICK_PROJECT_PARAM);
    if (url.href !== window.location.href) window.history.replaceState(window.history.state, '', url);
  } catch {
    // Trình duyệt chặn đổi đường dẫn: khung vẫn mở, chỉ là F5 không giữ được.
  }
}

export function clampQuickPanelWidth(width: number): number {
  if (!Number.isFinite(width)) return QUICK_PANEL_DEFAULT_WIDTH;
  return Math.round(Math.min(QUICK_PANEL_MAX_WIDTH, Math.max(QUICK_PANEL_MIN_WIDTH, width)));
}

function readWidth(): number {
  try {
    const raw = window.localStorage.getItem(QUICK_PANEL_WIDTH_KEY);
    return raw === null ? QUICK_PANEL_DEFAULT_WIDTH : clampQuickPanelWidth(Number(raw));
  } catch {
    return QUICK_PANEL_DEFAULT_WIDTH;
  }
}

function saveWidth(width: number): void {
  try {
    window.localStorage.setItem(QUICK_PANEL_WIDTH_KEY, String(width));
  } catch {
    // Không lưu được (chế độ riêng tư, bị chặn): bề rộng chỉ giữ trong phiên này.
  }
}

/** `true` khi màn hình khớp `query`; trình duyệt không có `matchMedia` (jsdom) thì coi như không khớp. */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(false);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return undefined;
    const list = window.matchMedia(query);
    const update = () => setMatches(list.matches);
    update();
    list.addEventListener?.('change', update);
    return () => list.removeEventListener?.('change', update);
  }, [query]);
  return matches;
}

export interface QuickProjectSelection {
  /** Dự án đang mở trong khung xem nhanh; `undefined` là khung đóng. */
  readonly projectId?: string;
  readonly select: (projectId: string) => void;
  readonly close: () => void;
  /** Bề rộng khung (px), đã kẹp trong giới hạn. */
  readonly width: number;
  /** Đổi bề rộng khi đang kéo; `commit` thì lưu lại cho lần sau. */
  readonly setWidth: (width: number, commit?: boolean) => void;
  /** Màn hẹp: khung phủ lên danh sách như ngăn kéo thay vì chia đôi. */
  readonly narrow: boolean;
}

/**
 * Dự án đang xem nhanh ở trang danh sách Dự án: ghi trên đường dẫn (`?quick=`) để F5 hay link chia sẻ mở lại đúng chỗ,
 * kèm bề rộng khung người dùng đã kéo. Đọc đường dẫn và bộ nhớ sau khi gắn để khớp lần vẽ ở máy chủ.
 */
export function useQuickProject(): QuickProjectSelection {
  const [projectId, setProjectId] = useState<string>();
  const [width, setWidthState] = useState(QUICK_PANEL_DEFAULT_WIDTH);
  const narrow = useMediaQuery(QUICK_PANEL_NARROW_QUERY);

  useEffect(() => {
    setProjectId(readQuickProject());
    setWidthState(readWidth());
    // Back / Forward của trình duyệt: đọc lại dự án từ đường dẫn.
    const sync = () => setProjectId(readQuickProject());
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, []);

  const select = useCallback((id: string) => {
    if (!SAFE_ID.test(id)) return;
    setProjectId(id);
    writeQuickProject(id);
  }, []);

  const close = useCallback(() => {
    setProjectId(undefined);
    writeQuickProject(undefined);
  }, []);

  const setWidth = useCallback((next: number, commit = false) => {
    const clamped = clampQuickPanelWidth(next);
    setWidthState(clamped);
    if (commit) saveWidth(clamped);
  }, []);

  return { projectId, select, close, width, setWidth, narrow };
}
