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
import { AssistantPopover, askAssistant, useAssistantTurn } from './assistant-popover';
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
  /** Có khi còn trao đổi cũ chưa tải: tải thêm cho đủ `count` dòng rồi trả về tất cả; `show` thì đưa luôn lên màn hình. */
  readonly loadOlder?: (count: number, show: boolean) => Promise<readonly AssistantSummaryNote[]>;
  /** Cuộn tới dòng trao đổi (vị trí trong `notes`) làm căn cứ của một việc còn chờ. */
  readonly onOpenNote?: (index: number) => void;
  /** Nút nằm ở dòng riêng: chỉ hiện khi đã có bản tóm tắt, để Trợ lý lỗi hay chưa xong thì màn hình như cũ. */
  readonly onlyWhenReady?: boolean;
}

interface Answer {
  /** Nội dung lúc hỏi; khác đi thì lần mở sau hỏi lại. */
  readonly content: string;
  readonly notes: readonly AssistantSummaryNote[];
  readonly text: string;
  readonly open: readonly AssistantSummaryPoint[];
}

const same = (left?: AssistantSummaryNote, right?: AssistantSummaryNote) =>
  left?.at === right?.at && left?.by === right?.by && left?.text === right?.text;

/**
 * Trợ lý tự tóm tắt một hồ sơ dài và báo ngay trên màn hình: vài câu và số việc còn chờ. Bấm vào thì thấy từng việc, mỗi
 * việc dẫn tới dòng trao đổi làm căn cứ. Có trao đổi mới thì tự tóm tắt lại.
 */
export function AssistantSummary(props: AssistantSummaryProps) {
  return <Summary key={`${props.summary.key}|${props.subject}`} {...props} />;
}

function Summary({ summary, subject, notes, loadOlder, onOpenNote, onlyWhenReady = false }: AssistantSummaryProps) {
  const [open, setOpen] = useState(false);
  const [answer, setAnswer] = useState<Answer>();
  const [notice, setNotice] = useState('');
  /** Dòng căn cứ đang tải để cuộn tới. */
  const [target, setTarget] = useState<AssistantSummaryNote>();
  const available = Boolean(loadOlder) || notes.reduce((sum, note) => sum + note.text.length, 0) >= summary.minChars;
  const newest = notes.at(-1);
  const content = `${newest?.at}|${newest?.text}`;
  const [turn, ask] = useAssistantTurn(available ? content : undefined);
  const latest = useRef({ notes, loadOlder, content });
  latest.current = { notes, loadOlder, content };

  useEffect(() => {
    if (!turn) return;
    const { notes: shown, loadOlder: load, content: current } = latest.current;
    const requestOf = (list: readonly AssistantSummaryNote[]): AssistantSummaryRequest => ({
      subject,
      notes: list
        .filter((note) => note.text.trim())
        .slice(-MAX_NOTES)
        .map(({ at, by, text }) => ({ at, by, text })),
    });
    let request = load && shown.length < MAX_NOTES ? undefined : requestOf(shown);
    setNotice('Đang tóm tắt…');
    return askAssistant<AssistantSummaryResponse>(
      `summaries/${encodeURIComponent(summary.key)}`,
      async () => (request ??= requestOf(load ? await load(MAX_NOTES, false) : shown)),
      (reply) => {
        if (reply.status === 'ready' && request)
          setAnswer({ ...reply, content: current, notes: request.notes });
        else setNotice('Trợ lý chưa tóm tắt được');
      },
    );
  }, [turn, summary.key, subject]);

  // Trợ lý chỉ vào dòng đã gửi; tìm lại dòng đó trong `notes` vì tin có thể đã thêm, xoá hay chưa tải.
  const points = (answer?.open ?? []).flatMap((point) => {
    const note = answer?.notes[point.note];
    const index = notes.findIndex((shown) => same(shown, note));
    return note && (index >= 0 || loadOlder) ? [{ text: point.text, index, note }] : [];
  });

  const targetIndex = target ? notes.findIndex((note) => same(note, target)) : -1;
  useEffect(() => {
    if (targetIndex < 0) return;
    setTarget(undefined);
    onOpenNote?.(targetIndex);
  }, [targetIndex]);

  const openNote = (note: AssistantSummaryNote, index: number) => {
    if (index >= 0) return onOpenNote?.(index);
    setTarget(note);
    loadOlder?.(MAX_NOTES, true).catch(() => setTarget(undefined));
  };

  return (
    <AssistantPopover
      label="Tóm tắt"
      title={summary.title}
      compact
      report={answer && { text: answer.text, more: points.length ? `Còn chờ ${points.length}` : undefined }}
      available={onlyWhenReady ? Boolean(answer) : available}
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next && answer?.content !== content) ask();
      }}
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
              onClick={() => leave(() => openNote(note, index))}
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
