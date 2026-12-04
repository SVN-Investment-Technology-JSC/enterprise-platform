'use client';

import type { AssistantReport as Report, AssistantReportResponse } from '@enterprise-platform/contracts-assistant';
import { AppIcon, authFetch, formatDate, useRealtimeEvent } from '@enterprise-platform/shared-ui';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { loadAssistantEnabled } from './assistant-launcher';
import styles from './assistant-report.module.scss';
import { AssistantFallback } from './shell-icons';

/** Các việc đã báo và người dùng đã đóng; nhớ theo trình duyệt. */
const seenKey = (userId: string) => `savina-assistant:seen:${userId}`;
/** Thẻ vừa đọc: sang phân hệ khác thì hiện ngay, chỉ đọc lại khi đã cũ. Đóng rồi thì để lâu hơn. */
const lastKey = (userId: string) => `savina-assistant:report:${userId}`;
const OPEN_FRESH_MS = 5 * 60_000;
const CLOSED_FRESH_MS = 30 * 60_000;
/** Chờ trang dựng xong mới hỏi; nhiều thông báo liền nhau thì gộp một lần hỏi. */
const PAGE_SETTLED_MS = 3_000;
const NEWS_SETTLED_MS = 20_000;
const MAX_RETRIES = 10;

function stored<T>(storage: () => Storage, key: string): T | undefined {
  try {
    return (JSON.parse(storage().getItem(key) ?? 'null') as T | null) ?? undefined;
  } catch {
    return undefined;
  }
}
function store(storage: () => Storage, key: string, value: unknown): void {
  try {
    storage().setItem(key, JSON.stringify(value));
  } catch {
    /* trình duyệt chặn lưu: thẻ vẫn hiện, chỉ không nhớ */
  }
}
const local = () => window.localStorage;
const session = () => window.sessionStorage;

/** Trang mở trong khung của phân hệ khác: khung ngoài đã báo. */
const framed = () => typeof window !== 'undefined' && window.self !== window.top;

/** Có việc chưa từng báo cho người này. */
function hasNews(report: Report, userId: string): boolean {
  const seen = new Set(stored<string[]>(local, seenKey(userId)));
  return report.marks.some((mark) => !seen.has(mark));
}

/** `2026-12-04 17:00` → `hôm nay 17:00`, ngày khác → `03/12/2026`. */
function dueLabel(due: string): string {
  const [day, time] = due.split(' ');
  const now = new Date();
  const today = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((part) => String(part).padStart(2, '0')).join('-');
  return day === today ? ['hôm nay', time].filter(Boolean).join(' ') : formatDate(day);
}

/**
 * Thẻ Trợ lý tự báo việc đang chờ người dùng, ở góc phải dưới mọi phân hệ. Tự đọc khi vào trang và khi có thông báo mới.
 * Đóng rồi thì chỉ hiện lại khi có việc chưa từng báo. Trợ lý lỗi thì không hiện gì.
 */
export function AssistantReport({
  userId,
  children,
}: {
  /** Chưa biết là ai, hoặc không phải người dùng công ty, thì bỏ trống. */
  readonly userId?: string;
  /** Thẻ nổi khác ở cùng góc: xếp bên dưới thẻ này. */
  readonly children?: ReactNode;
}) {
  return (
    <div className={styles.corner}>
      {userId && !framed() ? <Card key={userId} userId={userId} /> : null}
      {children}
    </div>
  );
}

function Card({ userId }: { readonly userId: string }) {
  const [report, setReport] = useState<Report>();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const read = useCallback(async (retries = MAX_RETRIES) => {
    if (!(await loadAssistantEnabled())) return;
    const reply = await authFetch('/api/assistant/v1/report', { cache: 'no-store' })
      .then((response) => (response.ok ? (response.json() as Promise<AssistantReportResponse>) : undefined))
      .catch(() => undefined);
    if (reply?.status !== 'ready') return;
    store(session, lastKey(userId), { at: Date.now(), report: reply });
    setReport(reply);
    if (reply.retryAfterMs && retries) plan(reply.retryAfterMs, retries - 1);
  }, []);
  const plan = useCallback((delay: number, retries?: number) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void read(retries), delay);
  }, []);

  useEffect(() => {
    const last = stored<{ at: number; report: Report }>(session, lastKey(userId));
    const age = last ? Date.now() - last.at : Infinity;
    if (last && age < CLOSED_FRESH_MS) setReport(last.report);
    if (!last || age > (hasNews(last.report, userId) ? OPEN_FRESH_MS : CLOSED_FRESH_MS)) plan(PAGE_SETTLED_MS);
    return () => clearTimeout(timer.current);
  }, []);
  useRealtimeEvent('notification.created', () => plan(NEWS_SETTLED_MS));

  if (!report || report.rows.length === 0 || !hasNews(report, userId)) return null;

  const close = () => {
    store(local, seenKey(userId), report.marks);
    setReport(undefined);
  };
  return (
    <aside className={styles.card} aria-label="Trợ lý báo">
      <header className={styles.head}>
        <AppIcon slot="header.assistant" fallback={AssistantFallback} className={styles.icon} />
        <strong>Trợ lý</strong>
        <button type="button" className={styles.close} aria-label="Đóng" onClick={close}>
          ×
        </button>
      </header>
      {report.first ? (
        <a className={styles.first} href={report.first.href} onClick={close}>
          Làm trước: <strong>{report.first.title}</strong>
          <span className={styles.note}>Hạn {dueLabel(report.first.due)}</span>
        </a>
      ) : null}
      {report.rows.map((row) => (
        <a key={row.label} className={styles.row} href={row.href} onClick={close}>
          <span>{row.label}</span>
          <strong>
            {row.count} {row.unit}
          </strong>
          {row.note ? <span className={styles.note}>{row.note}</span> : null}
        </a>
      ))}
    </aside>
  );
}
