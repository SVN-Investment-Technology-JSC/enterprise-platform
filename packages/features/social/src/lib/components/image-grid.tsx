'use client';

import type { SocialAttachment } from '@enterprise-platform/contracts-social';
import { useMemo, useState } from 'react';
import styles from '../social.module.scss';
import { ImageLightbox, type LightboxImage } from './image-lightbox';

const toLightboxImage = (image: SocialAttachment): LightboxImage => ({
  key: image.id,
  url: image.url ?? '',
  alt: image.fileName,
  fileName: image.fileName,
});

/** Lưới ảnh (tối đa 4 ô, ô cuối hiện "+N"); bấm ô mở hộp xem ảnh dùng chung, dùng cho bài viết và bình luận. */

export function ImageGrid({
  images,
  preview = false,
}: {
  readonly images: readonly SocialAttachment[];
  /** Xem trước tĩnh trong ô soạn: ô không bấm được, không mở hộp xem ảnh. */
  readonly preview?: boolean;
}) {
  const [viewing, setViewing] = useState<number>();
  const shown = images.slice(0, 4);
  const hidden = images.length - shown.length;
  const lightboxImages = useMemo(() => images.filter((image) => image.url).map(toLightboxImage), [images]);
  return (
    <>
      <div className={styles.imageGrid} data-count={shown.length}>
        {shown.map((image, index) =>
          preview ? (
            <div key={image.id} className={`${styles.imageCell} ${styles.imageCellStatic}`}>
              {image.url ? <img src={image.url} alt={image.fileName} loading="lazy" /> : null}
              {hidden > 0 && index === shown.length - 1 ? (
                <span className={styles.imageMore}>+{hidden}</span>
              ) : null}
            </div>
          ) : (
            <button
              key={image.id}
              type="button"
              className={styles.imageCell}
              aria-label={`Xem ảnh ${image.fileName}`}
              onClick={() => {
                const at = lightboxImages.findIndex((item) => item.key === image.id);
                if (at >= 0) setViewing(at);
              }}
            >
              {image.url ? (
                <img src={image.url} alt={image.fileName} loading="lazy" />
              ) : null}
              {hidden > 0 && index === shown.length - 1 ? (
                <span className={styles.imageMore}>+{hidden}</span>
              ) : null}
            </button>
          ),
        )}
      </div>
      {viewing !== undefined ? (
        <ImageLightbox
          images={lightboxImages}
          index={viewing}
          onIndex={setViewing}
          onClose={() => setViewing(undefined)}
        />
      ) : null}
    </>
  );
}
