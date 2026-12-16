import type { ChatAttachmentView, ChatSharedItem } from '@enterprise-platform/contracts-chat';
import { useCallback, useEffect, useRef, useState } from 'react';
import { chatApi } from './chat-api';
import type { NameOf } from './chat-model';

/**
 * Thư viện ảnh của MỘT cuộc trò chuyện cho màn xem ảnh lớn: các ảnh theo thứ tự thời gian (cũ đến mới), nạp thêm khi người xem
 * đi tới đầu hoặc cuối danh sách đã có. Ảnh "trước" là ảnh cũ hơn, ảnh "sau" là ảnh mới hơn.
 */
export interface GalleryImage {
  /** Duy nhất trong thư viện: `<messageId>:<chỉ số tệp trong tin>`. */
  readonly key: string;
  readonly attachment: ChatAttachmentView;
  readonly messageId?: string;
  readonly senderId?: string;
  readonly createdAt?: string;
}

export interface ImageGallery {
  /** Cũ đến mới. */
  readonly items: readonly GalleryImage[];
  /** Còn ảnh cũ hơn (hoặc mới hơn) chưa nạp. */
  readonly hasOlder: boolean;
  readonly hasNewer: boolean;
  readonly loadingOlder: boolean;
  readonly loadingNewer: boolean;
  readonly loadOlder: () => void;
  readonly loadNewer: () => void;
  /** URL ký sẵn (theo quyền) của một ảnh; `fresh` là bỏ URL đã nhớ, xin URL mới (ảnh lỗi tải vì URL hết hạn). */
  readonly resolveUrl: (attachment: ChatAttachmentView, fresh?: boolean) => Promise<string>;
  readonly nameOf?: NameOf;
  /** Tải ảnh về máy ("Tải về"); bỏ trống thì dùng đường tải của tệp chat. */
  readonly download?: (attachment: ChatAttachmentView) => Promise<void>;
  /** Tin của ảnh mở đầu: "Trả lời"/"Chuyển tiếp" chỉ áp cho ảnh của tin này. */
  readonly originMessageId?: string;
}

/** Số ảnh mỗi lần nạp thêm từ máy chủ. */
export const GALLERY_PAGE_SIZE = 30;
/** Còn chừng này ảnh nữa tới đầu/cuối danh sách đã có thì nạp trước. */
export const GALLERY_PREFETCH = 3;

const keyParts = (key: string): { messageId: string; index: number } => {
  const cut = key.lastIndexOf(':');
  return { messageId: key.slice(0, cut), index: Number(key.slice(cut + 1)) || 0 };
};

/** Thứ tự thời gian: giờ gửi, rồi mã tin (như máy chủ), rồi chỉ số tệp trong tin. */
export function compareGallery(a: GalleryImage, b: GalleryImage): number {
  const at = a.createdAt ? Date.parse(a.createdAt) : 0;
  const bt = b.createdAt ? Date.parse(b.createdAt) : 0;
  if (at !== bt) return at - bt;
  const pa = keyParts(a.key);
  const pb = keyParts(b.key);
  if (pa.messageId !== pb.messageId) return pa.messageId < pb.messageId ? -1 : 1;
  return pa.index - pb.index;
}

/** Gộp ảnh mới nạp vào danh sách: bỏ trùng (theo tệp), sắp lại theo thời gian. */
export function mergeGallery(current: readonly GalleryImage[], incoming: readonly GalleryImage[]): readonly GalleryImage[] {
  const known = new Set(current.map((item) => item.attachment.id));
  const fresh = incoming.filter((item) => !known.has(item.attachment.id));
  if (fresh.length === 0) return current;
  return [...current, ...fresh].sort(compareGallery);
}

/** Mục chia sẻ thành ảnh của thư viện; video và tệp khác bị bỏ. */
export function imagesOf(items: readonly ChatSharedItem[]): GalleryImage[] {
  return items.flatMap((item) =>
    item.attachment && item.attachment.isImage && !item.isVideo
      ? [{ key: item.key, attachment: item.attachment, messageId: item.messageId, senderId: item.senderId, createdAt: item.createdAt }]
      : [],
  );
}

/**
 * Mốc phân trang tiếp theo của một trang. Trang đầy thì bỏ phần tin cuối (có thể bị cắt giữa chừng) và quay lại đầu tin đó
 * (`<mã tin>:-1`), để mỗi tin luôn được nạp trọn và thứ tự không bị xen kẽ. `null` là đã hết.
 */
export function pageStep(page: { readonly items: readonly ChatSharedItem[]; readonly hasMore: boolean; readonly nextBefore: string | null; readonly nextAfter?: string | null }, forward: boolean): {
  readonly items: readonly ChatSharedItem[];
  readonly cursor: string | null;
} {
  if (!page.hasMore) return { items: page.items, cursor: null };
  const last = page.items[page.items.length - 1];
  const kept = last ? page.items.filter((item) => item.messageId !== last.messageId) : [];
  if (last && kept.length > 0) return { items: kept, cursor: `${last.messageId}:-1` };
  return { items: page.items, cursor: (forward ? page.nextAfter : page.nextBefore) ?? null };
}

interface GalleryState {
  readonly items: readonly GalleryImage[];
  readonly olderCursor: string | null;
  readonly newerCursor: string | null;
  readonly loadingOlder: boolean;
  readonly loadingNewer: boolean;
}

/**
 * Thư viện ảnh của cuộc trò chuyện, khởi đầu từ `seed` (ảnh đang mở và ảnh cùng tin, nếu biết) rồi nạp dần hai phía bằng mục
 * Ảnh/Video của hội thoại (`GET .../shared?kind=media`, trước và sau mốc). Lỗi nạp thì dừng ở phần đã có (mở lại để thử lại).
 */
export function useConversationGallery(
  conversationId: string,
  seed: readonly GalleryImage[],
  resolveUrl: ImageGallery['resolveUrl'],
  nameOf?: NameOf,
): ImageGallery {
  const [state, setState] = useState<GalleryState>(() => {
    const sorted = [...seed].sort(compareGallery);
    const first = sorted[0] ? keyParts(sorted[0].key).messageId : null;
    return {
      items: sorted,
      // Mốc theo CẢ TIN (`-1` = trước mục đầu của tin) để không sót ảnh cùng tin ở phía còn lại.
      olderCursor: first ? `${first}:-1` : null,
      newerCursor: sorted[sorted.length - 1]?.key ?? null,
      loadingOlder: false,
      loadingNewer: false,
    };
  });
  const live = useRef(state);
  live.current = state;
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const load = useCallback(
    (forward: boolean) => {
      const current = live.current;
      const cursor = forward ? current.newerCursor : current.olderCursor;
      if (!cursor || (forward ? current.loadingNewer : current.loadingOlder)) return;
      const busy = forward ? { loadingNewer: true } : { loadingOlder: true };
      live.current = { ...current, ...busy };
      setState((value) => ({ ...value, ...busy }));
      const options = forward ? { after: cursor, limit: GALLERY_PAGE_SIZE } : { before: cursor, limit: GALLERY_PAGE_SIZE };
      void chatApi
        .shared(conversationId, 'media', options)
        .then((page) => {
          if (!alive.current) return;
          const step = pageStep(page, forward);
          // Mốc không tiến thêm (máy chủ trả lặp): dừng, không quay vòng mãi.
          const next = step.cursor === cursor ? null : step.cursor;
          const idle = forward ? { loadingNewer: false, newerCursor: next } : { loadingOlder: false, olderCursor: next };
          setState((value) => ({ ...value, ...idle, items: mergeGallery(value.items, imagesOf(step.items)) }));
        })
        .catch(() => {
          if (!alive.current) return;
          // Dừng ở phần đã có: không tự thử lại vô hạn khi máy chủ lỗi.
          const stop = forward ? { loadingNewer: false, newerCursor: null } : { loadingOlder: false, olderCursor: null };
          setState((value) => ({ ...value, ...stop }));
        });
    },
    [conversationId],
  );

  const loadOlder = useCallback(() => load(false), [load]);
  const loadNewer = useCallback(() => load(true), [load]);
  const originMessageId = seed[0]?.messageId;
  return {
    items: state.items,
    hasOlder: state.olderCursor !== null,
    hasNewer: state.newerCursor !== null,
    loadingOlder: state.loadingOlder,
    loadingNewer: state.loadingNewer,
    loadOlder,
    loadNewer,
    resolveUrl,
    ...(nameOf ? { nameOf } : {}),
    ...(originMessageId ? { originMessageId } : {}),
  };
}
