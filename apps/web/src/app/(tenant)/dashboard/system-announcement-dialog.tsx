'use client';

import {
  PLATFORM_ANNOUNCEMENT_KIND_LABELS,
  PLATFORM_ANNOUNCEMENT_QUERY,
  PLATFORM_ANNOUNCEMENT_VIEW_ENDPOINT,
  isPlatformAnnouncementId,
  type PlatformAnnouncementView,
} from '@enterprise-platform/contracts-identity';
import { authFetch, formatDateTime } from '@enterprise-platform/shared-ui';
import { LoaderCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';

type State =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly announcement: PlatformAnnouncementView }
  | { readonly status: 'error'; readonly message: string };

/** Bỏ `?announcement=` khỏi địa chỉ (giữ tham số khác và phần #) để tải lại trang không mở lại hộp. */
function clearQuery(): void {
  const url = new URL(window.location.href);
  url.searchParams.delete(PLATFORM_ANNOUNCEMENT_QUERY);
  window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
}

/**
 * Hộp xem thông báo hệ thống (bảo trì, nghỉ lễ...): mở khi Bảng điều khiển có `?announcement=<id>` (liên kết của thông báo chuông,
 * đẩy mobile, trợ lý máy tính). Bấm ra ngoài hoặc Esc thì đóng.
 */
export function SystemAnnouncementDialog() {
  const [id, setId] = useState<string>();
  const [state, setState] = useState<State>({ status: 'loading' });

  useEffect(() => {
    const value = new URLSearchParams(window.location.search).get(PLATFORM_ANNOUNCEMENT_QUERY);
    if (!value) return;
    if (!isPlatformAnnouncementId(value)) {
      clearQuery();
      return;
    }
    setId(value);
    let cancelled = false;
    void (async () => {
      try {
        const response = await authFetch(`${PLATFORM_ANNOUNCEMENT_VIEW_ENDPOINT}/${encodeURIComponent(value)}`, { cache: 'no-store' });
        const payload: unknown = await response.json().catch(() => undefined);
        if (cancelled) return;
        if (!response.ok) {
          setState({ status: 'error', message: response.status === 404 ? 'Không tìm thấy thông báo.' : 'Không tải được thông báo.' });
          return;
        }
        setState({ status: 'ready', announcement: payload as PlatformAnnouncementView });
      } catch {
        if (!cancelled) setState({ status: 'error', message: 'Mất kết nối tới máy chủ.' });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  if (!id) return null;

  const close = () => {
    clearQuery();
    setId(undefined);
  };

  return (
    <Dialog open onOpenChange={(next: boolean) => (next ? undefined : close())}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] gap-0 overflow-hidden p-0 sm:max-w-2xl">
        <DialogHeader className="border-b px-4 pt-4 pb-3 sm:px-6">
          {state.status === 'ready' ? (
            <>
              <span className="text-xs font-semibold text-slate-500">
                {PLATFORM_ANNOUNCEMENT_KIND_LABELS[state.announcement.kind] ?? ''} · {formatDateTime(state.announcement.createdAt)}
              </span>
              <DialogTitle className="pr-8 text-lg font-bold break-words text-slate-900">{state.announcement.title}</DialogTitle>
            </>
          ) : (
            <DialogTitle className="pr-8 text-lg font-bold text-slate-900">Thông báo hệ thống</DialogTitle>
          )}
        </DialogHeader>
        <div className="min-h-0 overflow-y-auto px-4 py-4 sm:px-6">
          {state.status === 'loading' ? (
            <span className="inline-flex items-center gap-2 text-slate-500">
              <LoaderCircle className="size-4 animate-spin" aria-hidden />
              Đang tải...
            </span>
          ) : state.status === 'error' ? (
            <p className="text-slate-600">{state.message}</p>
          ) : (
            <p className="text-[15px] leading-relaxed break-words whitespace-pre-line text-slate-800">{state.announcement.body}</p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
