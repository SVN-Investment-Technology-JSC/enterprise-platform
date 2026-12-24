'use client';

import type { ConnectCallLogItem, ConnectCallLogPage } from '@enterprise-platform/contracts-connect';
import { PhoneIncoming, PhoneMissed, PhoneOutgoing, Users, Video } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { staffMeetingsApi, type StaffMeetingsApi } from '../meetings/connect-meetings-api';
import styles from '../meetings/meetings.module.css';

/** "1 giờ 05 phút", "3 phút 12 giây", "45 giây". */
export function callLogDuration(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return `${h} giờ ${String(m).padStart(2, '0')} phút`;
  return m > 0 ? `${m} phút ${s % 60} giây` : `${s % 60} giây`;
}

/** Dòng tổng ở đầu khối: "12 cuộc · 1 giờ 05 phút · 2 nhỡ". */
export function callLogSummaryText(summary: ConnectCallLogPage['summary']): string {
  if (summary.total === 0) return 'Chưa có cuộc gọi nào.';
  const parts = [`${summary.total} cuộc`];
  if (summary.totalSeconds > 0) parts.push(callLogDuration(summary.totalSeconds));
  if (summary.missed > 0) parts.push(`${summary.missed} nhỡ`);
  return parts.join(' · ');
}

const OUTCOME_TEXT: Readonly<Record<ConnectCallLogItem['outcome'], string>> = {
  answered: '',
  missed: 'Cuộc gọi nhỡ',
  declined: 'Bị từ chối',
  busy: 'Máy bận',
  cancelled: 'Đã huỷ',
  failed: 'Không kết nối được',
};

/** Chữ một dòng lịch sử (nhân viên xem): tiêu đề, dòng phụ, nhỡ hay không. */
export function callLogText(item: ConnectCallLogItem): { readonly title: string; readonly detail: string; readonly missed: boolean } {
  const media = item.media === 'video' ? 'video' : 'thoại';
  const who = item.direction === 'inbound' ? 'Khách gọi đến' : 'Gọi khách';
  const missed = item.outcome !== 'answered';
  const title = missed ? `${OUTCOME_TEXT[item.outcome]} · ${who.toLowerCase()}` : `${who} · ${callLogDuration(item.durationSeconds)}`;
  const staff = item.staff.map((s) => s.name).filter(Boolean);
  const customers = item.group ? item.customers.map((c) => c.name).filter(Boolean) : [];
  const detail = [item.group ? `Cuộc gọi nhóm ${media}` : `Cuộc gọi ${media}`, staff.length ? staff.join(', ') : null, customers.length ? `Khách: ${customers.join(', ')}` : null].filter(Boolean).join(' · ');
  return { title, detail, missed };
}

function shortTime(iso: string): string {
  const d = new Date(iso);
  return Number.isFinite(d.getTime()) ? d.toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
}

/**
 * LỊCH SỬ GỌI của một khách (mọi hội thoại) hoặc của một hội thoại, cho NHÂN VIÊN (mẫu màn 13: "Lịch sử gọi được lưu vào hồ sơ khách hàng ERP"). Dòng tổng + danh sách
 * (chiều gọi, nhỡ tô đỏ, thời lượng, nhân viên, giờ) + "Xem thêm". Phần W4 gắn vào khối "Hồ sơ ERP" của cột thông tin; `compact` bớt khoảng cách cho cột hẹp.
 */
export function ConnectCallHistory({
  customerId,
  conversationId,
  compact = false,
  pageSize = 10,
  api = staffMeetingsApi,
}: {
  readonly customerId?: string;
  readonly conversationId?: string;
  readonly compact?: boolean;
  readonly pageSize?: number;
  readonly api?: Pick<StaffMeetingsApi, 'callsOfCustomer' | 'callsOfConversation'>;
}) {
  const [items, setItems] = useState<readonly ConnectCallLogItem[]>();
  const [summary, setSummary] = useState<ConnectCallLogPage['summary']>();
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(false);
  const fetchPage = useCallback(
    (before?: string) => (customerId ? api.callsOfCustomer(customerId, before, pageSize) : conversationId ? api.callsOfConversation(conversationId, before, pageSize) : Promise.resolve(null)),
    [api, customerId, conversationId, pageSize],
  );
  useEffect(() => {
    let alive = true;
    setItems(undefined);
    setError(undefined);
    void fetchPage()
      .then((page) => {
        if (!alive || !page) return;
        setItems(page.items);
        setSummary(page.summary);
        setNext(page.nextBefore);
      })
      .catch((cause: unknown) => alive && setError(cause instanceof Error ? cause.message : 'Không tải được lịch sử gọi.'));
    return () => {
      alive = false;
    };
  }, [fetchPage]);
  const more = async () => {
    if (!next) return;
    setLoading(true);
    try {
      const page = await fetchPage(next);
      if (page) {
        setItems((list) => [...(list ?? []), ...page.items]);
        setNext(page.nextBefore);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không tải được lịch sử gọi.');
    } finally {
      setLoading(false);
    }
  };
  if (!customerId && !conversationId) return null;
  return (
    <div className={styles.history} style={compact ? { gap: 2 } : undefined} aria-label="Lịch sử gọi">
      {error ? (
        <span className={styles.error} role="alert">
          {error}
        </span>
      ) : null}
      {!items && !error ? <span className={styles.historySummary}>Đang tải…</span> : null}
      {summary ? <span className={styles.historySummary}>{callLogSummaryText(summary)}</span> : null}
      {(items ?? []).map((item) => {
        const text = callLogText(item);
        const Icon = text.missed ? PhoneMissed : item.group ? Users : item.media === 'video' ? Video : item.direction === 'inbound' ? PhoneIncoming : PhoneOutgoing;
        return (
          <div key={item.id} className={styles.historyItem} style={compact ? { padding: '4px 0' } : undefined}>
            <span className={`${styles.historyIcon} ${text.missed ? styles.historyIconMissed : ''}`} aria-hidden="true">
              <Icon />
            </span>
            <span className={styles.historyMain}>
              <b className={text.missed ? styles.historyMissed : undefined}>{text.title}</b>
              <span className={styles.historySub}>{text.detail}</span>
            </span>
            <time className={styles.historyTime} dateTime={item.startedAt}>
              {shortTime(item.startedAt)}
            </time>
          </div>
        );
      })}
      {next ? (
        <button type="button" className={styles.historyMore} disabled={loading} onClick={() => void more()}>
          {loading ? 'Đang tải…' : 'Xem thêm'}
        </button>
      ) : null}
    </div>
  );
}
