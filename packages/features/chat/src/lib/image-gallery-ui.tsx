'use client';

import { ChevronLeft, ChevronRight, LoaderCircle } from 'lucide-react';
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { dateTimeLabel } from './chat-model';
import styles from './chat.module.scss';
import type { GalleryImage, ImageGallery } from './image-gallery';
import { useInView } from './use-in-view';

/** Số ảnh thu nhỏ hiện mỗi phía của ảnh đang xem (dải ảnh chỉ vẽ một cửa sổ quanh ảnh hiện tại). */
export const THUMB_WINDOW = 12;
const SWIPE_MIN_PX = 56;

/** "3 / 12", thêm "+" khi còn ảnh chưa nạp (tổng chưa biết hết). */
export function galleryPosition(index: number, count: number, more: boolean): string {
  return `${index + 1} / ${count}${more ? '+' : ''}`;
}

/**
 * Vuốt ngang trên màn cảm ứng/bút để chuyển ảnh (chuột không tính; hai ngón là thu phóng nên bỏ qua; ảnh đang phóng to thì kéo ảnh).
 * Vuốt sang trái = ảnh sau (mới hơn), sang phải = ảnh trước (cũ hơn).
 */
export function useSwipeNav(enabled: boolean, onPrevious: () => void, onNext: () => void) {
  const gesture = useRef<{ x: number; y: number; pointers: number; multi: boolean } | null>(null);
  const latest = useRef({ enabled, onPrevious, onNext });
  latest.current = { enabled, onPrevious, onNext };
  return {
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => {
      if (event.pointerType === 'mouse') return;
      const current = gesture.current;
      if (current) {
        current.pointers += 1;
        current.multi = true;
      } else gesture.current = { x: event.clientX, y: event.clientY, pointers: 1, multi: false };
    },
    onPointerUp: (event: ReactPointerEvent<HTMLElement>) => {
      const current = gesture.current;
      if (!current || event.pointerType === 'mouse') return;
      current.pointers -= 1;
      if (current.pointers > 0) return;
      gesture.current = null;
      const dx = event.clientX - current.x;
      const dy = event.clientY - current.y;
      if (current.multi || !latest.current.enabled || Math.abs(dx) < SWIPE_MIN_PX || Math.abs(dx) < Math.abs(dy) * 1.5) return;
      if (dx < 0) latest.current.onNext();
      else latest.current.onPrevious();
    },
    onPointerCancel: () => {
      gesture.current = null;
    },
  };
}

/** Hai nút Ảnh trước (cũ hơn, bên trái) / Ảnh sau (mới hơn, bên phải); ở đầu/cuối thì không hiện, đang nạp thêm thì mờ. */
export function GalleryNav({ gallery, index, onGo }: { gallery: ImageGallery; index: number; onGo: (delta: -1 | 1) => void }) {
  const last = gallery.items.length - 1;
  const hasPrevious = index > 0;
  const hasNext = index < last;
  const showPrevious = hasPrevious || gallery.hasOlder;
  const showNext = hasNext || gallery.hasNewer;
  const stop = (event: { stopPropagation: () => void }) => event.stopPropagation();
  return (
    <>
      {showPrevious ? (
        <button
          type="button"
          className={`${styles.lightboxNav} ${styles.lightboxNavPrevious}`}
          aria-label="Ảnh trước"
          title="Ảnh trước (←)"
          disabled={!hasPrevious}
          aria-busy={!hasPrevious ? gallery.loadingOlder : undefined}
          onClick={(event) => {
            stop(event);
            onGo(-1);
          }}
        >
          {hasPrevious ? <ChevronLeft aria-hidden="true" /> : <LoaderCircle aria-hidden="true" className={styles.spin} />}
        </button>
      ) : null}
      {showNext ? (
        <button
          type="button"
          className={`${styles.lightboxNav} ${styles.lightboxNavNext}`}
          aria-label="Ảnh sau"
          title="Ảnh sau (→)"
          disabled={!hasNext}
          aria-busy={!hasNext ? gallery.loadingNewer : undefined}
          onClick={(event) => {
            stop(event);
            onGo(1);
          }}
        >
          {hasNext ? <ChevronRight aria-hidden="true" /> : <LoaderCircle aria-hidden="true" className={styles.spin} />}
        </button>
      ) : null}
    </>
  );
}

/** Người gửi, giờ gửi và vị trí "3 / 12" của ảnh đang xem. */
export function GalleryInfo({ gallery, index }: { gallery: ImageGallery; index: number }) {
  const entry = gallery.items[index];
  if (!entry) return null;
  const sender = entry.senderId && gallery.nameOf ? gallery.nameOf(entry.senderId) : '';
  const when = dateTimeLabel(entry.createdAt);
  const many = gallery.items.length > 1 || gallery.hasOlder || gallery.hasNewer;
  return (
    <div className={styles.lightboxInfo} onClick={(event) => event.stopPropagation()}>
      {sender ? <strong>{sender}</strong> : null}
      <span>
        {when}
        {when && many ? ' · ' : ''}
        {many ? (
          <span role="status" aria-live="polite" data-testid="gallery-position" style={{ whiteSpace: 'nowrap' }}>
            {galleryPosition(index, gallery.items.length, gallery.hasOlder || gallery.hasNewer)}
          </span>
        ) : null}
      </span>
    </div>
  );
}

function Thumb({ image, active, url, gallery, onPick }: { image: GalleryImage; active: boolean; url: string | undefined; gallery: ImageGallery; onPick: () => void }) {
  const [ref, inView] = useInView<HTMLButtonElement>();
  const [own, setOwn] = useState<string | undefined>();
  const node = useRef<HTMLButtonElement | null>(null);
  const resolve = gallery.resolveUrl;
  const attachment = image.attachment;
  useEffect(() => {
    if (url || own || !inView) return;
    let live = true;
    resolve(attachment)
      .then((value) => live && setOwn(value))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [attachment, inView, own, resolve, url]);
  useEffect(() => {
    if (active) node.current?.scrollIntoView?.({ inline: 'center', block: 'nearest' });
  }, [active]);
  const src = url ?? own;
  return (
    <button
      ref={(element) => {
        node.current = element;
        ref(element);
      }}
      type="button"
      className={active ? `${styles.lightboxThumb} ${styles.lightboxThumbActive}` : styles.lightboxThumb}
      aria-label={`Xem ảnh ${attachment.fileName}`}
      aria-current={active ? 'true' : undefined}
      onClick={onPick}
    >
      {src ? <img src={src} alt="" loading="lazy" draggable={false} /> : null}
    </button>
  );
}

/** Dải ảnh thu nhỏ để nhảy nhanh (chỉ một cửa sổ quanh ảnh hiện tại; ẩn ở màn hẹp bằng CSS). */
export function GalleryThumbs({
  gallery,
  index,
  urls,
  onPick,
}: {
  gallery: ImageGallery;
  index: number;
  urls: Readonly<Record<string, string>>;
  onPick: (image: GalleryImage) => void;
}) {
  if (gallery.items.length < 2) return null;
  const from = Math.max(0, index - THUMB_WINDOW);
  const to = Math.min(gallery.items.length, index + THUMB_WINDOW + 1);
  return (
    <div className={styles.lightboxThumbs} role="group" aria-label="Ảnh trong cuộc trò chuyện" onClick={(event) => event.stopPropagation()}>
      {gallery.items.slice(from, to).map((image, offset) => (
        <Thumb
          key={image.attachment.id}
          image={image}
          active={from + offset === index}
          url={urls[image.attachment.id]}
          gallery={gallery}
          onPick={() => onPick(image)}
        />
      ))}
    </div>
  );
}
