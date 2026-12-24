'use client';

import {
  CONNECT_WORK_KIND_INFO,
  CONNECT_WORK_KINDS,
  workLinkNeedsAttention,
  workLinkSubtitle,
  type ConnectWorkKind,
  type ConnectWorkLinkPage,
  type ConnectWorkLinkView,
} from '@enterprise-platform/contracts-connect';
import { Search } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { ConnectCardIcon } from '../erp-card';
import ui from '../ui.module.css';
import { workApi, type WorkApi } from './work-api';
import { useWorkCapabilities, useWorkLinksVersion } from './work-state';
import css from './work.module.css';

/** Việc cần chú ý ("!") lên đầu, còn lại mới nhất trước (trong trang đã tải). */
export function sortHubRows(items: readonly ConnectWorkLinkView[]): ConnectWorkLinkView[] {
  return [...items].sort((a, b) => Number(workLinkNeedsAttention(b)) - Number(workLinkNeedsAttention(a)) || b.createdAt.localeCompare(a.createdAt));
}

/**
 * Hub "Liên kết từ chat" của NHÂN VIÊN (mẫu màn 18): chip Tất cả / Task n / Project n / Contract n / Invoice n / Maint. n / Support n, mỗi dòng
 * biểu tượng, mã + tên, "trạng thái · người phụ trách", "!" khi khẩn cấp/quá hạn. Bấm dòng → mở đúng tin gốc trong khung chat. Máy chủ lọc theo
 * phạm vi hội thoại và quyền đọc phân hệ gốc.
 */
export function WorkHub({ onOpen, api = workApi }: { readonly onOpen: (link: ConnectWorkLinkView) => void; readonly api?: WorkApi }) {
  const caps = useWorkCapabilities(api);
  const version = useWorkLinksVersion();
  const [kind, setKind] = useState<ConnectWorkKind | undefined>();
  const [q, setQ] = useState('');
  const [page, setPage] = useState<ConnectWorkLinkPage>();
  const [more, setMore] = useState<ConnectWorkLinkView[]>([]);
  const [error, setError] = useState<string>();

  const load = useCallback(async () => {
    try {
      setPage(await api.links({ ...(kind ? { kind } : {}), ...(q.trim() ? { q: q.trim() } : {}) }));
      setMore([]);
      setError(undefined);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không tải được liên kết.');
    }
  }, [api, kind, q]);
  useEffect(() => {
    if (!caps) return undefined;
    const timer = setTimeout(() => void load(), q ? 250 : 0);
    return () => clearTimeout(timer);
  }, [caps, load, q, version]);

  if (!caps) return <div className={ui.empty}>Bạn chưa được dùng Liên kết từ chat.</div>;
  const readable = CONNECT_WORK_KINDS.filter((k) => caps.readableKinds.includes(k));
  const rows = sortHubRows([...(page?.items ?? []), ...more]);
  const loadMore = async () => {
    if (!page?.nextBefore) return;
    const next = await api.links({ ...(kind ? { kind } : {}), ...(q.trim() ? { q: q.trim() } : {}), before: page.nextBefore }).catch(() => null);
    if (next) {
      setMore((current) => [...current, ...next.items]);
      setPage({ ...page, nextBefore: next.nextBefore });
    }
  };
  return (
    <div className={css.hub} aria-label="Liên kết từ chat">
      <div className={ui.listHead}>
        <label className={ui.search}>
          <Search size={15} aria-hidden="true" />
          <input aria-label="Tìm liên kết theo mã, tên, khách" placeholder="Tìm mã, tên, khách" value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
      </div>
      <div className={css.hubTags} role="group" aria-label="Lọc theo loại">
        <button type="button" className={css.hubTag} data-all="true" aria-pressed={!kind} onClick={() => setKind(undefined)}>Tất cả</button>
        {readable.map((k) => (
          <button key={k} type="button" className={css.hubTag} data-kind={k} aria-pressed={kind === k} onClick={() => setKind(kind === k ? undefined : k)}>
            {CONNECT_WORK_KIND_INFO[k].chip} {page?.counts[k] ?? 0}
          </button>
        ))}
      </div>
      {error ? <p className={ui.err} role="alert" style={{ padding: '0 12px' }}>{error}</p> : null}
      <div className={ui.rows}>
        {page && rows.length === 0 ? <div className={ui.empty}>{q ? 'Không tìm thấy' : 'Chưa có bản ghi nào tạo từ chat'}</div> : null}
        {rows.map((link) => (
          <button key={link.id} type="button" className={css.hubRow} onClick={() => onOpen(link)} title={link.customerName ? `Khách: ${link.customerName}` : undefined}>
            <span className={css.hubIcon} aria-hidden="true"><ConnectCardIcon name={link.icon} /></span>
            <span className={css.hubText}>
              <b>{link.code ? `${link.code} ` : ''}{link.title}</b>
              <span>{workLinkSubtitle(link) || (link.customerName ?? '')}</span>
            </span>
            {workLinkNeedsAttention(link) ? <span className={css.bang} title={link.overdue ? 'Quá hạn' : 'Khẩn cấp'}>!</span> : null}
          </button>
        ))}
        {page?.nextBefore ? <button type="button" className={`${ui.btn} ${ui.sm}`} style={{ margin: 8 }} onClick={() => void loadMore()}>Xem thêm</button> : null}
        <p className={css.hubNote}>Mỗi bản ghi mở lại đúng đoạn chat gốc; trạng thái ERP đổi → bot báo vào chat.</p>
      </div>
    </div>
  );
}
