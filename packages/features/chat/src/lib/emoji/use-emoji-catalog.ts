'use client';

import { useEffect, useState } from 'react';
import { buildEmojiCatalog, detectEmojiVersion, platformHidesFlags, type EmojiCatalog } from './emoji-model';

/** Danh mục emoji (khoảng 1.900 biểu tượng) chỉ tải khi cần: mở bảng emoji hoặc gõ `:tên`. Dùng chung một bản cho cả trang. */
let catalogPromise: Promise<EmojiCatalog> | null = null;

export function loadEmojiCatalog(): Promise<EmojiCatalog> {
  catalogPromise ??= import('./emoji-data.generated').then((module) =>
    buildEmojiCatalog(module.EMOJI_GROUPS, { maxVersion: detectEmojiVersion(), hideFlags: platformHidesFlags() }),
  );
  return catalogPromise;
}

/** `enabled` false thì chưa tải. Trả null cho tới khi sẵn sàng. */
export function useEmojiCatalog(enabled = true): EmojiCatalog | null {
  const [catalog, setCatalog] = useState<EmojiCatalog | null>(null);
  useEffect(() => {
    if (!enabled || catalog) return;
    let cancelled = false;
    loadEmojiCatalog().then(
      (loaded) => {
        if (!cancelled) setCatalog(loaded);
      },
      () => {
        catalogPromise = null;
      },
    );
    return () => {
      cancelled = true;
    };
  }, [enabled, catalog]);
  return catalog;
}
