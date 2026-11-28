'use client';

import type { CustomerTimelineEntry } from '@enterprise-platform/contracts-crm';
import { formatDateTime } from '@enterprise-platform/shared-ui';
import { CalendarClock, CircleDot, FileSignature, FileText, History, ShieldCheck, ShoppingCart, Target, Wallet } from 'lucide-react';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { errorMessage, loadTimeline } from '../crm-api';
import { useCrm } from '../crm-context';
import { describeTimelineEntry, personName } from '../sales.model';
import styles from '../sales.module.scss';
import { Card, EmptyState, ErrorState, FlowList, LoadingState, type FlowEntry } from '../ui';
import { timelineTarget, type TimelineHandlers } from './customer.model';

/** Biểu tượng theo loại mục; loại mới (báo giá, đơn...) thêm ở đây, thiếu thì dùng chấm tròn. */
const ICONS: Partial<Record<CustomerTimelineEntry['kind'], ReactNode>> = {
  'opportunity-created': <Target size={13} />,
  'opportunity-stage-changed': <Target size={13} />,
  activity: <CalendarClock size={13} />,
  quote: <FileText size={13} />,
  contract: <FileSignature size={13} />,
  order: <ShoppingCart size={13} />,
  receivable: <Wallet size={13} />,
  warranty: <ShieldCheck size={13} />,
};

/**
 * Dòng thời gian khách hàng: dự án bán hàng, chuyển giai đoạn, hoạt động, báo giá, hợp đồng, đơn bán, công nợ,
 * bảo hành; mới nhất trước, tải thêm theo trang. Bấm tiêu đề để mở chứng từ. API đã lọc theo phạm vi dữ liệu.
 */
export function CustomerTimeline({
  customerId,
  onOpenOpportunity,
  onOpenQuote,
  onOpenContract,
  onOpenOrder,
  onOpenWarranty,
}: {
  customerId: string;
  onOpenOpportunity: (id: string) => void;
  onOpenQuote?: (id: string) => void;
  onOpenContract?: (id: string) => void;
  onOpenOrder?: (id: string) => void;
  onOpenWarranty?: (id: string) => void;
}) {
  const { people } = useCrm();
  const [entries, setEntries] = useState<CustomerTimelineEntry[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string>();

  const load = useCallback(
    (after?: string) => {
      setLoading(true);
      loadTimeline(customerId, after)
        .then((page) => {
          setEntries((current) => (after ? [...current, ...page.items] : [...page.items]));
          setCursor(page.nextCursor);
          setError(undefined);
        })
        .catch((cause) => setError(errorMessage(cause, 'Không tải được dòng thời gian.')))
        .finally(() => {
          setLoading(false);
          setLoaded(true);
        });
    },
    [customerId],
  );

  useEffect(() => load(), [load]);

  const handlers: TimelineHandlers = { onOpenOpportunity, onOpenQuote, onOpenContract, onOpenOrder, onOpenWarranty };
  const flow: FlowEntry[] = entries.map((entry) => {
    const { title, detail } = describeTimelineEntry(entry);
    const open = timelineTarget(entry, handlers);
    return {
      id: `${entry.kind}:${entry.id}`,
      tone: 'done',
      icon: ICONS[entry.kind] ?? <CircleDot size={13} />,
      title: open ? (
        <button type="button" className={styles.linkButton} onClick={open}>
          {title}
        </button>
      ) : (
        title
      ),
      meta: [formatDateTime(entry.at), entry.actorId ? personName(people, entry.actorId) : ''].filter(Boolean).join(' · '),
      note: detail,
    };
  });

  return (
    <Card title="Dòng thời gian" subtitle="Mọi việc đã diễn ra với khách hàng, mới nhất trước." icon={<History size={16} />}>
      {error && !entries.length ? (
        <ErrorState message={error} onRetry={() => load()} />
      ) : !loaded ? (
        <LoadingState lines={5} />
      ) : !entries.length ? (
        <EmptyState compact title="Chưa có sự kiện nào" description="Dự án, báo giá, hợp đồng, đơn bán và hoạt động với khách sẽ hiện ở đây." />
      ) : (
        <>
          <FlowList aria-label="Dòng thời gian khách hàng" entries={flow} />
          {error ? <ErrorState compact message={error} onRetry={() => load(cursor ?? undefined)} /> : null}
          {cursor ? (
            <div>
              <button type="button" className={styles.buttonGhost} disabled={loading} onClick={() => load(cursor)}>
                {loading ? 'Đang tải…' : 'Xem thêm'}
              </button>
            </div>
          ) : null}
        </>
      )}
    </Card>
  );
}
