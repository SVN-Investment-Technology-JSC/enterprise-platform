'use client';

import {
  CHAT_STICKER_CREDIT,
  CHAT_STICKER_PACKS,
  chatStickerEmoji,
  searchChatStickers,
} from '@enterprise-platform/contracts-chat';
import { Clock, Info, Search, Star, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import styles from '../emoji-sticker.module.scss';
import { LottieSticker } from './lottie-sticker';

const RECENT = 'recent';
const FAVORITE = 'favorite';

export interface StickerTabProps {
  readonly recent: readonly string[];
  readonly favorites: readonly string[];
  readonly autoFocus: boolean;
  readonly onSend: (id: string) => void;
  readonly onToggleFavorite: (id: string) => void;
}

/** Tab "Nhãn dán": tìm kiếm, thanh bộ (gần đây, yêu thích, các bộ), lưới nhãn dán; bấm một nhãn dán là gửi ngay. */
export function StickerTab({ recent, favorites, autoFocus, onSend, onToggleFavorite }: StickerTabProps) {
  const [pack, setPack] = useState<string>(recent.length > 0 ? RECENT : (CHAT_STICKER_PACKS[0]?.id ?? RECENT));
  const [query, setQuery] = useState('');
  const [hover, setHover] = useState<string | null>(null);
  const [credit, setCredit] = useState(false);
  const searching = query.trim().length > 0;

  const ids = useMemo(() => {
    if (searching) return searchChatStickers(query);
    if (pack === RECENT) return recent;
    if (pack === FAVORITE) return favorites;
    return CHAT_STICKER_PACKS.find((item) => item.id === pack)?.stickerIds ?? [];
  }, [searching, query, pack, recent, favorites]);

  const emptyText = searching ? 'Không có nhãn dán phù hợp' : pack === RECENT ? 'Chưa dùng nhãn dán nào' : pack === FAVORITE ? 'Chưa có nhãn dán yêu thích' : '';

  return (
    <div className={styles.tabBody}>
      <div className={styles.searchRow}>
        <label className={styles.searchBox}>
          <Search size={16} aria-hidden />
          <input
            type="search"
            className={styles.searchInput}
            value={query}
            autoFocus={autoFocus}
            placeholder="Tìm nhãn dán"
            aria-label="Tìm nhãn dán"
            onChange={(event) => setQuery(event.target.value)}
          />
          {query ? (
            <button type="button" className={styles.searchClear} aria-label="Xoá từ khoá" onClick={() => setQuery('')}>
              <X size={14} aria-hidden />
            </button>
          ) : null}
        </label>
        <button
          type="button"
          className={credit ? `${styles.infoButton} ${styles.infoButtonOn}` : styles.infoButton}
          aria-label="Nguồn nhãn dán"
          title="Nguồn nhãn dán"
          aria-expanded={credit}
          onClick={() => setCredit((value) => !value)}
        >
          <Info size={16} aria-hidden />
        </button>
      </div>
      {credit ? <p className={styles.credit}>{CHAT_STICKER_CREDIT}</p> : null}
      {searching ? null : (
        <div className={styles.groupTabs} role="tablist" aria-label="Bộ nhãn dán">
          <PackTab id={RECENT} label="Gần đây" selected={pack === RECENT} onSelect={setPack}>
            <Clock size={18} aria-hidden />
          </PackTab>
          <PackTab id={FAVORITE} label="Yêu thích" selected={pack === FAVORITE} onSelect={setPack}>
            <Star size={18} aria-hidden />
          </PackTab>
          {CHAT_STICKER_PACKS.map((item) => (
            <PackTab key={item.id} id={item.id} label={item.label} selected={pack === item.id} onSelect={setPack}>
              <span className={styles.packIcon}>{chatStickerEmoji(item.stickerIds[0] ?? '')}</span>
            </PackTab>
          ))}
        </div>
      )}
      <div className={styles.viewport} role="region" aria-label={searching ? 'Kết quả nhãn dán' : 'Nhãn dán'}>
        {ids.length === 0 ? <p className={styles.note}>{emptyText}</p> : null}
        {!searching && pack !== RECENT && pack !== FAVORITE ? (
          <p className={styles.sectionTitle}>{CHAT_STICKER_PACKS.find((item) => item.id === pack)?.label}</p>
        ) : null}
        <div className={styles.stickerGrid}>
          {ids.map((id) => {
            const starred = favorites.includes(id);
            return (
              <div
                key={id}
                className={styles.stickerCell}
                onMouseEnter={() => setHover(id)}
                onMouseLeave={() => setHover((value) => (value === id ? null : value))}
                onFocus={() => setHover(id)}
                onBlur={() => setHover((value) => (value === id ? null : value))}
              >
                <button type="button" className={styles.stickerButton} aria-label="Gửi nhãn dán" title="Gửi nhãn dán" onClick={() => onSend(id)}>
                  <LottieSticker id={id} size={64} mode="hover" active={hover === id} />
                </button>
                <button
                  type="button"
                  className={starred ? `${styles.starButton} ${styles.starButtonOn}` : styles.starButton}
                  aria-label={starred ? 'Bỏ yêu thích' : 'Yêu thích'}
                  aria-pressed={starred}
                  title={starred ? 'Bỏ yêu thích' : 'Yêu thích'}
                  onClick={() => onToggleFavorite(id)}
                >
                  <Star size={13} aria-hidden />
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function PackTab({
  id,
  label,
  selected,
  onSelect,
  children,
}: {
  id: string;
  label: string;
  selected: boolean;
  onSelect: (id: string) => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={selected}
      aria-label={label}
      title={label}
      className={selected ? `${styles.groupTab} ${styles.groupTabOn}` : styles.groupTab}
      onClick={() => onSelect(id)}
    >
      {children}
    </button>
  );
}
