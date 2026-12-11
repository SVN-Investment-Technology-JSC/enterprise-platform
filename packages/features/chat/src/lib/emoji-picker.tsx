'use client';

import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { EmojiTab } from './emoji/emoji-tab';
import { loadEmojiTone, recentEmoji, rememberEmoji, saveEmojiTone } from './emoji/emoji-model';
import { useEmojiCatalog } from './emoji/use-emoji-catalog';
import styles from './emoji-sticker.module.scss';
import { StickerTab } from './stickers/sticker-tab';
import { favoriteStickers, loadPickerTab, recentStickers, rememberSticker, savePickerTab, toggleFavoriteSticker, type PickerTab } from './stickers/sticker-store';

/** Thuộc tính đánh dấu nút mở bảng: bấm vào nút đó khi bảng đang mở không bị tính là bấm ra ngoài (để nút đóng được bảng). */
export const EMOJI_TOGGLE_ATTR = 'data-emoji-toggle';

/** Cửa sổ hẹp (điện thoại, trợ lý máy tính): bảng trượt từ đáy thay vì neo cạnh nút. */
const NARROW_QUERY = '(max-width: 520px)';

function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(() => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(NARROW_QUERY).matches);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia(NARROW_QUERY);
    const update = () => setNarrow(query.matches);
    update();
    query.addEventListener?.('change', update);
    return () => query.removeEventListener?.('change', update);
  }, []);
  return narrow;
}

export interface EmojiPickerProps {
  /** Chèn emoji vào ô soạn. */
  readonly onPick: (emoji: string) => void;
  /** Có thì hiện thêm tab "Nhãn dán"; bấm một nhãn dán là gửi ngay. Vắng (chat cuộc gọi, trao đổi công việc) thì chỉ có emoji. */
  readonly onSendSticker?: (stickerId: string) => void;
  /** `escape`: người dùng bấm Esc (nơi dùng trả tiêu điểm về ô soạn). */
  readonly onClose: (reason?: 'escape') => void;
  /** Lớp thêm để nơi dùng đặt lại vị trí/kích thước (chat cuộc gọi dùng khung hẹp); có lớp này thì luôn là bảng nổi, không trượt từ đáy. */
  readonly className?: string;
}

/**
 * Bảng chọn emoji và nhãn dán của ô soạn tin (như Zalo): tab "Nhãn dán" (bộ, gần đây, yêu thích, tìm kiếm) và tab "Emoji" (đủ bộ Unicode, nhóm,
 * tìm kiếm không dấu, màu da, dùng gần đây). Máy tính: bảng nổi neo cạnh nút; cửa sổ hẹp: bảng trượt từ đáy.
 */
export function EmojiPicker({ onPick, onSendSticker, onClose, className }: EmojiPickerProps) {
  const narrow = useNarrow();
  const sheet = narrow && !className;
  const hasStickers = Boolean(onSendSticker);
  const [tab, setTab] = useState<PickerTab>(() => (hasStickers ? loadPickerTab() : 'emoji'));
  const [recent, setRecent] = useState<string[]>(() => recentEmoji());
  const [tone, setTone] = useState(() => loadEmojiTone());
  const [stickerRecent, setStickerRecent] = useState<string[]>(() => recentStickers());
  const [favorites, setFavorites] = useState<string[]>(() => favoriteStickers());
  const catalog = useEmojiCatalog(tab === 'emoji');
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDown = (event: Event) => {
      const target = event.target as Element | null;
      if (!target || panel.current?.contains(target) || target.closest?.(`[${EMOJI_TOGGLE_ATTR}]`)) return;
      onClose();
    };
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose('escape');
      }
    };
    document.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [onClose]);

  const choose = useCallback((next: PickerTab) => {
    setTab(next);
    savePickerTab(next);
  }, []);

  const onTabKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    choose(tab === 'sticker' ? 'emoji' : 'sticker');
  };

  const body = (
    <div
      ref={panel}
      className={[styles.picker, sheet ? styles.pickerSheet : styles.pickerPopover, className ?? ''].filter(Boolean).join(' ')}
      role="dialog"
      aria-label={hasStickers ? 'Chọn emoji và nhãn dán' : 'Chọn biểu tượng cảm xúc'}
    >
      {hasStickers ? (
        <div className={styles.mainTabs} role="tablist" aria-label="Loại" onKeyDown={onTabKey}>
          {(['sticker', 'emoji'] as const).map((id) => (
            <button
              key={id}
              type="button"
              role="tab"
              id={`ep-picker-tab-${id}`}
              aria-selected={tab === id}
              tabIndex={tab === id ? 0 : -1}
              className={tab === id ? `${styles.mainTab} ${styles.mainTabOn}` : styles.mainTab}
              onClick={() => choose(id)}
            >
              {id === 'sticker' ? 'Nhãn dán' : 'Emoji'}
            </button>
          ))}
        </div>
      ) : null}
      {tab === 'sticker' && onSendSticker ? (
        <StickerTab
          recent={stickerRecent}
          favorites={favorites}
          autoFocus={!sheet}
          onSend={(id) => {
            setStickerRecent(rememberSticker(id));
            onSendSticker(id);
            if (sheet) onClose();
          }}
          onToggleFavorite={(id) => setFavorites(toggleFavoriteSticker(id))}
        />
      ) : (
        <EmojiTab
          catalog={catalog}
          recent={recent}
          tone={tone}
          autoFocus={!sheet}
          onTone={(next) => {
            setTone(next);
            saveEmojiTone(next);
          }}
          onPick={(char) => {
            setRecent(rememberEmoji(char));
            onPick(char);
          }}
        />
      )}
    </div>
  );

  if (!sheet) return body;
  return createPortal(
    <div className={styles.sheetLayer}>
      <div className={styles.sheetBackdrop} aria-hidden="true" />
      {body}
    </div>,
    document.body,
  );
}
