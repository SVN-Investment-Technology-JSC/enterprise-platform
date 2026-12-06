'use client';

import {
  WORKSPACE_ASSISTANT_SUMMARIES,
  type StandaloneTaskProgressReport,
  type WorkItem,
  type WorkItemProgressReport,
} from '@enterprise-platform/contracts-workspace';
import { AssistantSummary } from '@enterprise-platform/feature-module-shell';
import { useEffect, useRef, useState } from 'react';
import * as api from '../workspace-api';
import { formatDate } from '../workspace-labels';
import styles from '../workspace.module.scss';
import { useDirectory } from './use-directory';

/**
 * Lịch sử báo cáo tiến độ của một công việc: ngày, người báo, phần trăm và mô tả, mới nhất trước.
 * Nạp lại khi tiến độ hay trạng thái của việc đổi (vừa có báo cáo mới hoặc việc được mở lại).
 */
export function ProgressHistoryPanel({
  item,
  subject = '',
  request,
  load = (id) => api.listWorkItemProgressReports(id),
  bare = false,
  onCount,
}: {
  item: Pick<WorkItem, 'id' | 'progressPercent' | 'status' | 'updatedAt'>;
  /** Tên công việc, cho nút tóm tắt cạnh tiêu đề. */
  subject?: string;
  /** Yêu cầu khi giao việc, đưa vào lúc duyệt: Trợ lý đối chiếu các báo cáo với yêu cầu này. */
  request?: { readonly at: string; readonly by: string; readonly text: string };
  /** Cách nạp lịch sử; mặc định là việc trong dự án, Công việc khác truyền hàm riêng. */
  load?: (id: string) => Promise<{ items: (WorkItemProgressReport | StandaloneTaskProgressReport)[] }>;
  /** Không vẽ thẻ và tiêu đề: dùng khi nằm trong một tab đã có tên. */
  bare?: boolean;
  /** Báo số báo cáo mỗi khi nạp xong, để tab hiện số đếm. */
  onCount?: (count: number) => void;
}) {
  const directory = useDirectory();
  const [reports, setReports] = useState<readonly (WorkItemProgressReport | StandaloneTaskProgressReport)[]>();
  const [failed, setFailed] = useState(false);
  const listRef = useRef<HTMLUListElement>(null);
  // Hàm nạp có thể là hàm tạo mới mỗi lần vẽ: giữ bản mới nhất mà không chạy lại effect chỉ vì nó đổi.
  const loadRef = useRef(load);
  loadRef.current = load;
  const countRef = useRef(onCount);
  countRef.current = onCount;

  useEffect(() => {
    let alive = true;
    setFailed(false);
    loadRef.current(item.id)
      .then((result) => {
        if (!alive) return;
        setReports(result.items);
        countRef.current?.(result.items.length);
      })
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [item.id, item.progressPercent, item.status, item.updatedAt]);

  // Danh sách hiện mới nhất trước; Trợ lý đọc theo thứ tự thời gian.
  const reported = [...(reports ?? [])].reverse().map((report) => ({
    at: report.reportedOn,
    by: directory.nameOf(report.reportedBy),
    text: report.description ?? '',
  }));
  const comparing = request && reported.some((note) => note.text.trim());
  const notes = comparing ? [request, ...reported] : reported;

  const Wrapper = bare ? 'div' : 'section';
  return (
    <Wrapper className={bare ? undefined : styles.panel}>
      {bare ? null : (
        <>
          <h3>Lịch sử tiến độ</h3>
          <div className={styles.progressSummary}>
            <AssistantSummary
              summary={comparing ? WORKSPACE_ASSISTANT_SUMMARIES.result : WORKSPACE_ASSISTANT_SUMMARIES.task}
              subject={subject}
              notes={notes}
              onOpenNote={(index) => {
                const row =
                  notes[index] === request
                    ? document.querySelector('[aria-label="Mô tả công việc"]')
                    : listRef.current?.children[notes.length - 1 - index];
                row?.scrollIntoView({ block: 'center' });
              }}
            />
          </div>
        </>
      )}
      {failed ? (
        <p className={styles.muted}>Không tải được lịch sử tiến độ lúc này.</p>
      ) : !reports ? (
        <p className={styles.muted}>Đang tải…</p>
      ) : reports.length === 0 ? (
        <p className={styles.muted}>Chưa có báo cáo tiến độ nào.</p>
      ) : (
        <ul className={styles.progressHistory} ref={listRef}>
          {reports.map((report) => (
            <li key={report.id}>
              <div className={styles.progressHistoryHead}>
                <b>{report.percent}%</b>
                <span>
                  {formatDate(report.reportedOn)} · {directory.nameOf(report.reportedBy)}
                </span>
              </div>
              {report.description ? <p>{report.description}</p> : null}
            </li>
          ))}
        </ul>
      )}
    </Wrapper>
  );
}
