'use client';

import { Search, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { dateTimeLabel, type NameOf } from './chat-model';
import styles from './chat.module.scss';

/** Một kết quả tìm tin: đủ để hiện người gửi, giờ và đoạn trích chứa từ khoá. */
export interface SearchHit {
  readonly id: string;
  readonly senderId: string;
  readonly body: string;
  readonly createdAt: string;
  readonly hasAttachments: boolean;
}

export interface SearchPage {
  readonly hits: readonly SearchHit[];
  readonly hasMore: boolean;
}

const DEBOUNCE_MS = 300;
const CONTEXT_CHARS = 36;

/** Cắt đoạn quanh lần xuất hiện đầu của từ khoá và bôi nổi từ khoá (không phân biệt hoa thường). */
export function highlightHit(body: string, query: string): ReactNode {
  const flat = body.replace(/\s+/g, ' ').trim();
  const at = flat.toLocaleLowerCase('vi').indexOf(query.toLocaleLowerCase('vi'));
  if (at < 0) return flat.slice(0, 120);
  const from = Math.max(0, at - CONTEXT_CHARS);
  const to = Math.min(flat.length, at + query.length + CONTEXT_CHARS * 2);
  return (
    <>
      {from > 0 ? '…' : ''}
      {flat.slice(from, at)}
      <mark className={styles.searchMark}>{flat.slice(at, at + query.length)}</mark>
      {flat.slice(at + query.length, to)}
      {to < flat.length ? '…' : ''}
    </>
  );
}

/**
 * Ô "Tìm tin nhắn" trong một cuộc trò chuyện (chat nội bộ và trao đổi công việc dùng chung): gõ từ khoá, danh sách kết quả
 * mới → cũ ("Xem thêm" lấy trang kế); bấm một kết quả thì nhảy tới tin đó. Esc hoặc nút ✕ đóng.
 */
export function ThreadSearch({
  search,
  nameOf,
  onJump,
  onClose,
}: {
  search: (query: string, before: string | null) => Promise<SearchPage>;
  nameOf: NameOf;
  /** Nhảy tới tin (tải thêm nếu chưa có trên màn hình); ném lỗi nếu không tới được. */
  onJump: (messageId: string) => Promise<void> | void;
  onClose: () => void;
}) {
  const [text, setText] = useState('');
  const [hits, setHits] = useState<readonly SearchHit[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [state, setState] = useState<'idle' | 'loading' | 'done' | 'error'>('idle');
  const [error, setError] = useState<string | null>(null);
  const sequence = useRef(0);
  const input = useRef<HTMLInputElement>(null);
  const query = text.trim();

  useEffect(() => input.current?.focus(), []);

  const run = useCallback(
    async (value: string, before: string | null) => {
      const mine = ++sequence.current;
      setState('loading');
      try {
        const page = await search(value, before);
        if (mine !== sequence.current) return;
        setHits((current) => (before ? [...current, ...page.hits] : page.hits));
        setHasMore(page.hasMore);
        setError(null);
        setState('done');
      } catch (cause) {
        if (mine !== sequence.current) return;
        setError(cause instanceof Error ? cause.message : 'Không tìm được tin nhắn.');
        setState('error');
      }
    },
    [search],
  );

  // Gõ xong một lúc mới tìm (gộp các phím liền nhau); xoá hết thì bỏ kết quả.
  useEffect(() => {
    if (!query) {
      sequence.current += 1;
      setHits([]);
      setHasMore(false);
      setState('idle');
      setError(null);
      return;
    }
    const timer = setTimeout(() => void run(query, null), DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query, run]);

  const pick = async (hit: SearchHit) => {
    try {
      await onJump(hit.id);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không mở được tin nhắn này.');
      setState('error');
    }
  };

  return (
    <div className={styles.searchPanel} role="search" aria-label="Tìm tin nhắn">
      <div className={styles.searchBar}>
        <Search aria-hidden="true" />
        <input
          ref={input}
          type="text"
          value={text}
          maxLength={100}
          placeholder="Tìm tin nhắn trong cuộc trò chuyện"
          aria-label="Từ khoá tìm tin nhắn"
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              // Có chữ thì Esc xoá chữ trước; ô trống mới đóng.
              if (text) setText('');
              else onClose();
            }
          }}
        />
        {text ? (
          <button
            type="button"
            className={styles.pickerSearchClear}
            aria-label="Xoá tìm kiếm"
            title="Xoá tìm kiếm"
            onClick={() => {
              setText('');
              input.current?.focus();
            }}
          >
            <X aria-hidden="true" />
          </button>
        ) : null}
        <button type="button" className={styles.iconButton} aria-label="Đóng tìm kiếm" title="Đóng" onClick={onClose}>
          <X aria-hidden="true" />
        </button>
      </div>
      {query ? (
        <div className={styles.searchResults} role="list" aria-label="Kết quả tìm kiếm" aria-busy={state === 'loading'}>
          {state === 'loading' && hits.length === 0 ? <p className={styles.searchNote}>Đang tìm…</p> : null}
          {state === 'done' && hits.length === 0 ? <p className={styles.searchNote}>Không có tin nhắn nào chứa “{query}”.</p> : null}
          {hits.map((hit) => (
            <button key={hit.id} type="button" role="listitem" className={styles.searchHit} onClick={() => void pick(hit)}>
              <span className={styles.searchHitMeta}>
                <strong>{nameOf(hit.senderId)}</strong>
                <small>{dateTimeLabel(hit.createdAt)}</small>
              </span>
              <span className={styles.searchHitBody}>{highlightHit(hit.body, query)}</span>
            </button>
          ))}
          {hasMore ? (
            <button
              type="button"
              className={styles.linkButton}
              disabled={state === 'loading'}
              onClick={() => void run(query, hits[hits.length - 1]?.id ?? null)}
            >
              {state === 'loading' ? 'Đang tải…' : 'Xem thêm kết quả'}
            </button>
          ) : null}
          {state === 'error' && error ? (
            <p className={`${styles.searchNote} ${styles.statusFailed}`} role="alert">
              {error}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
