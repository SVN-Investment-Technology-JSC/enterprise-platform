'use client';

import type {
  AssistantSummary as SummaryDeclaration,
  AssistantSummaryNote,
  AssistantSummaryPoint,
  AssistantSummaryRequest,
  AssistantSummaryResponse,
} from '@enterprise-platform/contracts-assistant';
import { formatDate } from '@enterprise-platform/shared-ui';
import { useEffect, useRef, useState } from 'react';
import { AssistantPopover, askAssistant } from './assistant-popover';
import styles from './assistant-popover.module.scss';

/** Số dòng tối đa của một lời gọi (`AssistantSummaryRequest`). */
const MAX_NOTES = 200;

export interface AssistantSummaryProps {
  /** Khai báo của phân hệ, ví dụ `WORKSPACE_ASSISTANT_SUMMARIES.task`. */
  readonly summary: Pick<SummaryDeclaration, 'key' | 'title' | 'minChars'>;
  /** Tên hồ sơ, ví dụ tên công việc. */
  readonly subject: string;
  /** Phần trao đổi người xem đang thấy, mới nhất ở cuối. */
  readonly notes: readonly AssistantSummaryNote[];
  /** Có khi còn trao đổi cũ chưa tải: tải thêm cho đủ `count` dòng rồi trả về tất cả. */
  readonly loadOlder?: (count: number) => Promise<readonly AssistantSummaryNote[]>;
  /** Cuộn tới dòng trao đổi (vị trí trong `notes`) làm căn cứ của một việc còn chờ. */
  readonly onOpenNote?: (index: number) => void;
}

interface Answer {
  /** Thân đã gửi; nội dung hồ sơ khác đi thì lần mở sau hỏi lại. */
  readonly asked: string;
  readonly notes: readonly AssistantSummaryNote[];
  readonly text: string;
  readonly open: readonly AssistantSummaryPoint[];
}

/** Nút tóm tắt một hồ sơ: vài câu và các việc còn chờ, mỗi việc dẫn tới dòng trao đổi làm căn cứ. */
export function AssistantSummary({ summary, subject, notes, loadOlder, onOpenNote }: AssistantSummaryProps) {
  const [open, setOpen] = useState(false);
  const [answer, setAnswer] = useState<Answer>();
  const [notice, setNotice] = useState('');
  const latest = useRef({ notes, loadOlder, answer });
  latest.current = { notes, loadOlder, answer };

  useEffect(() => {
    if (!open) return;
    const { notes: shown, loadOlder: load } = latest.current;
    const requestOf = (list: readonly AssistantSummaryNote[]): AssistantSummaryRequest => ({
      subject,
      notes: list
        .filter((note) => note.text.trim())
        .slice(-MAX_NOTES)
        .map(({ at, by, text }) => ({ at, by, text })),
    });
    let request = load && shown.length < MAX_NOTES ? undefined : requestOf(shown);
    if (request && latest.current.answer?.asked === JSON.stringify(request)) return;
    setAnswer(undefined);
    setNotice('Đang tóm tắt…');
    return askAssistant<AssistantSummaryResponse>(
      `summaries/${encodeURIComponent(summary.key)}`,
      async () => (request ??= requestOf(load ? await load(MAX_NOTES) : shown)),
      (reply) => {
        if (reply.status === 'ready' && request)
          setAnswer({ ...reply, asked: JSON.stringify(request), notes: request.notes });
        else setNotice('Trợ lý chưa tóm tắt được');
      },
    );
  }, [open, summary.key, subject]);

  // Trợ lý chỉ vào dòng đã gửi; tìm lại dòng đó trong `notes` vì tin có thể đã thêm, xoá từ lúc hỏi.
  const points = (answer?.open ?? []).flatMap((point) => {
    const sent = answer?.notes[point.note];
    const index = notes.findIndex((note) => note.at === sent?.at && note.by === sent.by && note.text === sent.text);
    return index < 0 ? [] : [{ text: point.text, index, note: notes[index] }];
  });

  return (
    <AssistantPopover
      label="Tóm tắt"
      title={summary.title}
      compact
      available={Boolean(loadOlder) || notes.reduce((sum, note) => sum + note.text.length, 0) >= summary.minChars}
      open={open}
      onOpenChange={setOpen}
    >
      {(leave) => (
        <>
          <div role="status" className={styles.text}>
            {answer?.text ?? notice}
          </div>
          {points.length > 0 ? (
            <div className={styles.head}>
              <strong>Còn chờ</strong>
            </div>
          ) : null}
          {points.map(({ text, index, note }, position) => (
            <button
              key={position}
              type="button"
              className={styles.row}
              disabled={!onOpenNote}
              onClick={() => leave(() => onOpenNote?.(index))}
            >
              <span className={styles.label}>{text}</span>{' '}
              <span className={styles.totals}>
                {note.by} · {formatDate(note.at)}
              </span>
            </button>
          ))}
          {answer ? <div className={styles.source}>Trợ lý</div> : null}
        </>
      )}
    </AssistantPopover>
  );
}
