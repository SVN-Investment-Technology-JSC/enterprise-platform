'use client';

import { CALENDAR_DISPATCH_HISTORY_ACTION_LABEL, type CalendarDispatchHistory } from '@enterprise-platform/contracts-calendar';
import { Loader2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { CalendarApi } from './calendar-api';
import { formatDateOf, hhmmOfIso } from './date-utils';
import parts from './fleet-requests.module.css';
import ui from './calendar-ui.module.css';

/** Nạp lịch sử điều chỉnh của một chuyến (mới nhất trên cùng). Không có quyền xem hoặc lỗi thì `error`, không chặn phần còn lại của hộp thoại. */
export function useDispatchHistory(api: CalendarApi, dispatchId: string | null, enabled = true) {
  const [history, setHistory] = useState<CalendarDispatchHistory | null>(null);
  const [loading, setLoading] = useState(Boolean(dispatchId && enabled));
  const [error, setError] = useState('');
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!dispatchId || !enabled) {
      setHistory(null);
      setLoading(false);
      return undefined;
    }
    let alive = true;
    setLoading(true);
    setError('');
    api
      .dispatchHistory(dispatchId)
      .then((result) => alive && setHistory(result))
      .catch((cause: unknown) => alive && setError(cause instanceof Error ? cause.message : 'Không tải được lịch sử.'))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [api, dispatchId, enabled, tick]);
  const reload = useCallback(() => setTick((value) => value + 1), []);
  return { history, loading, error, reload };
}

/**
 * Lịch sử điều chỉnh của một chuyến: mỗi dòng là một lần xếp, duyệt, sửa, huỷ hoặc khôi phục, mới nhất trên cùng, kèm người làm, lúc nào, lý do và từng
 * trường đổi từ giá trị cũ sang mới. Tài xế (mức cơ bản) chỉ thấy đổi gì, lúc nào.
 */
export function DispatchHistoryList({ history, loading, error }: { readonly history: CalendarDispatchHistory | null; readonly loading: boolean; readonly error: string }) {
  if (loading && !history) {
    return (
      <p className={parts.empty}>
        <Loader2 size={16} className={ui.spin} aria-hidden /> Đang tải lịch sử...
      </p>
    );
  }
  if (error) return <p className={parts.empty}>{error}</p>;
  if (!history) return null;
  if (!history.available) return <p className={parts.empty}>Lịch sử điều chỉnh chưa khả dụng (hệ thống chưa cập nhật cơ sở dữ liệu).</p>;
  if (history.entries.length === 0) return <p className={parts.empty}>Chưa có điều chỉnh nào.</p>;
  return (
    <ol className={parts.historyList} aria-label="Lịch sử điều chỉnh">
      {history.entries.map((entry) => (
        <li key={entry.id} className={parts.historyItem}>
          <div className={parts.historyHead}>
            <strong>{CALENDAR_DISPATCH_HISTORY_ACTION_LABEL[entry.action]}</strong>
            <span className={parts.muted}>
              {hhmmOfIso(entry.createdAt)} {formatDateOf(new Date(entry.createdAt))}
              {entry.actorName ? ` · ${entry.actorName}` : ''}
            </span>
          </div>
          {entry.reason ? <p className={parts.historyReason}>Lý do: {entry.reason}</p> : null}
          {entry.changes.length > 0 ? (
            <ul className={parts.historyChanges}>
              {entry.changes.map((change) => (
                <li key={change.field}>
                  <span className={parts.muted}>{change.label}:</span> {change.from ?? 'Trống'} <span aria-hidden>→</span>
                  <span className={parts.srOnly}> đổi thành </span> {change.to ?? 'Trống'}
                </li>
              ))}
            </ul>
          ) : null}
        </li>
      ))}
    </ol>
  );
}
