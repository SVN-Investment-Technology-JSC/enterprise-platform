'use client';

import { CONNECT_SEARCH_MIN_LENGTH, foldQuickReplyText, type ConnectMessageSearchHit } from '@enterprise-platform/contracts-connect';
import type { ChatSearchProvider } from '@enterprise-platform/feature-chat';
import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { messageActionsApi, type MessageActionsApi } from './message-actions-api';
import mx from './message-actions.module.css';
import { messageExcerpt } from './saved-messages';
import { shortTime } from './ui-parts';

const DEBOUNCE_MS = 300;

/** Một kết quả của mục tìm thêm (vd. đơn hàng của phần W4). */
export interface ConnectSearchItem {
  readonly id: string;
  readonly title: string;
  readonly subtitle?: string;
  readonly meta?: string;
  readonly onOpen: () => void;
}

/** Mục tìm thêm ở ô "Tìm kiếm hội thoại, đơn hàng..." của khách: tiêu đề nhóm + hàm tìm (đã giới hạn số kết quả ở máy chủ). */
export interface ConnectSearchSection {
  readonly key: string;
  readonly title: string;
  readonly search: (query: string, signal: AbortSignal) => Promise<readonly ConnectSearchItem[]>;
}

let sections: readonly ConnectSearchSection[] = [];
const listeners = new Set<() => void>();

/**
 * CHỖ CẮM của ô tìm danh sách kênh phía khách (mẫu màn 3): phần khác (W4 "Đơn hàng") đăng ký thêm một mục kết quả mà không phải sửa màn danh sách. Trả hàm gỡ.
 */
export function registerConnectSearchSection(section: ConnectSearchSection): () => void {
  sections = [...sections.filter((s) => s.key !== section.key), section];
  listeners.forEach((listener) => listener());
  return () => {
    sections = sections.filter((s) => s !== section);
    listeners.forEach((listener) => listener());
  };
}

function useSections(): readonly ConnectSearchSection[] {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => sections,
    () => sections,
  );
}

/** Tô đậm chữ khớp (không phân biệt dấu) trong một đoạn ngắn quanh chỗ khớp. */
export function highlightExcerpt(text: string, query: string, radius = 40): ReactNode {
  const line = text.replace(/\s+/g, ' ').trim();
  const needle = foldQuickReplyText(query.trim());
  if (!needle) return line.slice(0, radius * 2);
  // Bỏ dấu giữ nguyên độ dài với chữ tiếng Việt dựng sẵn (NFC) nên vị trí khớp dùng lại được cho chữ gốc.
  const folded = foldQuickReplyText(line.normalize('NFC'));
  const at = folded.length === line.length ? folded.indexOf(needle) : -1;
  if (at < 0) return line.slice(0, radius * 2);
  const from = Math.max(0, at - radius);
  return (
    <>
      {from > 0 ? '…' : ''}
      {line.slice(from, at)}
      <mark>{line.slice(at, at + needle.length)}</mark>
      {line.slice(at + needle.length, at + needle.length + radius)}
    </>
  );
}

/**
 * Kết quả tìm của ô "Tìm kiếm hội thoại, đơn hàng..." (phía khách): mục "Tin nhắn" (tin chữ trên mọi hội thoại của khách, không phân biệt dấu) và các mục
 * đăng ký thêm (`registerConnectSearchSection`). Chỉ tìm khi gõ từ 2 ký tự, chờ 0,3 giây sau phím cuối.
 */
export function ConnectMessageSearchResults({ kind = 'customer', query, meId, onOpen, api: injected }: {
  kind?: 'customer' | 'staff';
  query: string;
  meId: string;
  onOpen: (conversationId: string, messageId: string) => void;
  api?: MessageActionsApi;
}) {
  const api = useMemo(() => injected ?? messageActionsApi(kind), [injected, kind]);
  const extra = useSections();
  const [hits, setHits] = useState<readonly ConnectMessageSearchHit[]>();
  const [more, setMore] = useState<Record<string, readonly ConnectSearchItem[]>>({});
  const [error, setError] = useState<string>();
  const text = query.trim();
  const enough = text.length >= CONNECT_SEARCH_MIN_LENGTH;
  useEffect(() => {
    if (!enough) {
      setHits(undefined);
      setMore({});
      return undefined;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void api
        .search(text)
        .then((page) => {
          if (!controller.signal.aborted) {
            setHits(page.hits);
            setError(undefined);
          }
        })
        .catch((cause: unknown) => !controller.signal.aborted && setError(cause instanceof Error ? cause.message : 'Không tìm được tin nhắn.'));
      for (const section of extra) {
        void section
          .search(text, controller.signal)
          .then((items) => !controller.signal.aborted && setMore((current) => ({ ...current, [section.key]: items })))
          .catch(() => undefined);
      }
    }, DEBOUNCE_MS);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [api, enough, extra, text]);
  if (!enough) return null;
  return (
    <div data-message-search="">
      {extra.map((section) =>
        (more[section.key] ?? []).length > 0 ? (
          <section key={section.key} aria-label={section.title}>
            <div className={mx.sectionTitle}>{section.title}</div>
            {(more[section.key] ?? []).map((item) => (
              <button key={item.id} type="button" className={mx.hit} onClick={item.onOpen}>
                <span className={mx.hitTitle}>{item.title}{item.meta ? <span>{item.meta}</span> : null}</span>
                {item.subtitle ? <span className={mx.hitBody}>{item.subtitle}</span> : null}
              </button>
            ))}
          </section>
        ) : null,
      )}
      <section aria-label="Tin nhắn">
        <div className={mx.sectionTitle}>Tin nhắn</div>
        {error ? <div className={mx.hitBody} role="alert" style={{ padding: '4px 12px' }}>{error}</div> : null}
        {!hits && !error ? <div className={mx.hitBody} style={{ padding: '4px 12px' }}>Đang tìm…</div> : null}
        {hits && hits.length === 0 ? <div className={mx.hitBody} style={{ padding: '4px 12px' }}>Không có tin nhắn nào khớp “{text}”.</div> : null}
        {(hits ?? []).map((hit) => (
          <button key={hit.message.id} type="button" className={mx.hit} onClick={() => onOpen(hit.conversation.id, hit.message.id)}>
            <span className={mx.hitTitle}>
              {hit.conversation.title}
              <span>{shortTime(hit.message.createdAt)}</span>
            </span>
            <span className={mx.hitBody}>
              {hit.message.senderId.toLowerCase() === meId.toLowerCase() ? 'Bạn: ' : hit.message.senderName ? `${hit.message.senderName}: ` : ''}
              {highlightExcerpt(messageExcerpt(hit.message), text)}
            </span>
          </button>
        ))}
      </section>
    </div>
  );
}

/**
 * Nguồn Tin nhắn / File của ô tìm (cùng khung kết quả với chat nội bộ: `ChatGlobalSearchResults`): tin và tệp trên mọi hội thoại của người gọi, tìm trên máy chủ,
 * không phân biệt dấu. Khách: hội thoại mình là thành viên; nhân viên: danh sách chat của mình + nhóm khách mình tham gia.
 */
export function connectSearchProvider(api: MessageActionsApi): ChatSearchProvider {
  return {
    messages: async (query, before) => {
      const page = await api.search(query, before, 20);
      return {
        rows: page.hits.map((hit) => ({
          key: hit.message.id, conversationId: hit.conversation.id, messageId: hit.message.id, title: hit.conversation.title,
          senderId: hit.message.senderId, senderName: hit.message.senderName, body: messageExcerpt(hit.message), createdAt: hit.message.createdAt,
        })),
        hasMore: page.hasMore,
        next: page.nextBefore,
      };
    },
    files: async (query) => {
      const page = await api.searchFiles(query, 30);
      return {
        rows: page.hits.map((hit) => ({
          key: hit.attachment.id, conversationId: hit.conversation.id, messageId: hit.messageId, title: hit.conversation.title,
          senderId: hit.senderId, senderName: hit.senderName, fileName: hit.attachment.fileName, sizeBytes: hit.attachment.sizeBytes, createdAt: hit.createdAt,
        })),
        hasMore: page.hasMore,
      };
    },
  };
}

/** Các mục tìm đăng ký thêm (vd. "Đơn hàng" của W4) ở tab "Tất cả" của ô tìm phía khách; gõ từ 2 ký tự, chờ 0,3 giây. */
export function ConnectSearchExtras({ query }: { query: string }) {
  const extra = useSections();
  const [more, setMore] = useState<Record<string, readonly ConnectSearchItem[]>>({});
  const text = query.trim();
  const enough = text.length >= CONNECT_SEARCH_MIN_LENGTH;
  useEffect(() => {
    if (!enough || extra.length === 0) {
      setMore({});
      return undefined;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      for (const section of extra) {
        void section
          .search(text, controller.signal)
          .then((items) => !controller.signal.aborted && setMore((current) => ({ ...current, [section.key]: items })))
          .catch(() => undefined);
      }
    }, DEBOUNCE_MS);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [enough, extra, text]);
  if (!enough) return null;
  return (
    <>
      {extra.map((section) =>
        (more[section.key] ?? []).length > 0 ? (
          <section key={section.key} aria-label={section.title}>
            <div className={mx.sectionTitle}>{section.title}</div>
            {(more[section.key] ?? []).map((item) => (
              <button key={item.id} type="button" className={mx.hit} onClick={item.onOpen}>
                <span className={mx.hitTitle}>{item.title}{item.meta ? <span>{item.meta}</span> : null}</span>
                {item.subtitle ? <span className={mx.hitBody}>{item.subtitle}</span> : null}
              </button>
            ))}
          </section>
        ) : null,
      )}
    </>
  );
}
