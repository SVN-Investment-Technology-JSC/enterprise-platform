'use client';

import type { OpportunityBoard, OpportunitySummary, Pipeline, StageRef } from '@enterprise-platform/contracts-crm';
import { toast } from '@enterprise-platform/shared-ui';
import { CalendarClock } from 'lucide-react';
import { useCallback, useEffect, useState, type DragEvent } from 'react';
import { changeOpportunityStage, errorMessage, loadBoard } from '../crm-api';
import { useCanWrite, useCrm } from '../crm-context';
import { canDropStage, describeStageError, findStage, formatMoney, isClosedStage, moveCard, personName, replaceCard, stageNeedsReason } from '../sales.model';
import { Avatar, EmptyState, ErrorState, LoadingState, formatDisplayDate } from '../ui';
import { ConfirmDecision } from '../ui/confirm-decision';
import { CareSuggestionDialog } from './care-suggestion-dialog';
import { shouldOfferCareFollowUp } from './care-suggestion.model';
import view from './opportunities.module.scss';
import styles from '../sales.module.scss';
import { LostReasonDialog } from './opportunity-dialogs';
import { boardTotals, isCloseDateOverdue } from './opportunity-view.model';

function stageRef(board: OpportunityBoard, code: string): StageRef | undefined {
  return board.columns.find((column) => column.stage === code)?.stageInfo;
}

function cx(...names: (string | false | undefined)[]): string {
  return names.filter(Boolean).join(' ');
}

/**
 * Kanban dự án bán hàng của một luồng: mỗi giai đoạn một cột (số dự án, tổng giá trị), kéo thẻ sang cột khác để đổi
 * giai đoạn. Chỉ thả được vào giai đoạn là bước chuyển cấu hình của luồng (cột không nhận thì mờ đi). Thả vào giai
 * đoạn cần lý do (Thua) mở hộp nhập lý do trước khi gọi API. Chuyển lạc quan, lỗi thì thẻ về cột cũ.
 * `onTotals` báo tổng số dự án cho đầu trang.
 */
export function OpportunityKanban({
  q,
  ownerUserId,
  pipeline,
  refresh,
  onOpen,
  onTotals,
}: {
  q: string;
  ownerUserId: string;
  pipeline: Pipeline | undefined;
  refresh: number;
  onOpen: (id: string) => void;
  onTotals?: (count: number | undefined) => void;
}) {
  const { people } = useCrm();
  const canWrite = useCanWrite();
  const [board, setBoard] = useState<OpportunityBoard>();
  const [error, setError] = useState<string>();
  const [dragging, setDragging] = useState<{ id: string; from: string }>();
  const [over, setOver] = useState<string>();
  const [pendingLost, setPendingLost] = useState<{ card: OpportunitySummary; to: string }>();
  /** Thẻ vừa kéo sang cột khác, chờ người dùng đồng ý. */
  const [pendingMove, setPendingMove] = useState<{ card: OpportunitySummary; to: string }>();
  /** Dự án vừa Thua ở luồng bật gợi ý: hiện hộp thoại tạo lịch chăm sóc lại (P2F-01). */
  const [careFor, setCareFor] = useState<{ id: string; name: string; ownerUserId: string }>();

  const pipelineId = pipeline?.id;
  const load = useCallback(() => {
    if (!pipelineId) return;
    loadBoard({ q: q || undefined, ownerUserId: ownerUserId || undefined, pipelineId, includeBranch: true })
      .then((next) => {
        setBoard(next);
        setError(undefined);
      })
      .catch((cause) => setError(errorMessage(cause, 'Không tải được kanban dự án bán hàng.')));
  }, [q, ownerUserId, pipelineId]);

  useEffect(() => load(), [load, refresh]);

  const ready = board && pipeline && board.pipeline.id === pipeline.id ? board : undefined;
  const totalCount = ready ? boardTotals(ready).count : undefined;
  useEffect(() => onTotals?.(totalCount), [onTotals, totalCount]);

  /** Chuyển lạc quan rồi gọi API; lỗi thì trả bảng cũ (thẻ về cột cũ). */
  async function move(card: OpportunitySummary, to: string, reason?: string) {
    if (!board) return;
    const moved = moveCard(board, card.id, to);
    if (!moved) return;
    const previous = board;
    setBoard(moved.board);
    try {
      const saved = await changeOpportunityStage(card.id, { stage: to, reason, version: card.version });
      setBoard((current) => (current ? replaceCard(current, saved) : current));
      toast.success(`Đã chuyển "${saved.name}" sang ${saved.stageInfo.name}.`);
      if (shouldOfferCareFollowUp(saved)) setCareFor({ id: saved.id, name: saved.name, ownerUserId: saved.ownerUserId });
    } catch (cause) {
      setBoard(previous);
      throw cause;
    }
  }

  function onDrop(event: DragEvent, to: string) {
    event.preventDefault();
    setOver(undefined);
    const current = dragging;
    setDragging(undefined);
    if (!board || !current || !canDropStage(pipeline, current.from, to)) return;
    const card = board.columns.find((column) => column.stage === current.from)?.items.find((item) => item.id === current.id);
    if (!card) return;
    if (stageNeedsReason(findStage(pipeline, to))) return setPendingLost({ card, to });
    setPendingMove({ card, to });
  }

  /** Chuyển giai đoạn sau khi người dùng đồng ý; lỗi ném ra để hộp xác nhận giữ mở. */
  async function confirmMove(card: OpportunitySummary, to: string) {
    try {
      await move(card, to);
    } catch (cause) {
      throw new Error(describeStageError(cause, 'Không chuyển được giai đoạn.'));
    }
  }

  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!pipeline) return <EmptyState title="Chưa có luồng bán hàng nào" />;
  if (!ready) return <LoadingState lines={5} label="Đang tải kanban" />;

  return (
    <>
      <div className={view.board}>
        {ready.columns.map((column) => {
          const droppable = dragging ? canDropStage(pipeline, dragging.from, column.stage) : false;
          const className = cx(
            view.column,
            view[`column_${column.stageInfo.semantic}`],
            dragging && droppable && view.columnDroppable,
            dragging && !droppable && dragging.from !== column.stage && view.columnBlocked,
            over === column.stage && droppable && view.columnOver,
          );
          return (
            <section
              key={column.stageInfo.id}
              className={className}
              aria-label={column.stageInfo.name}
              onDragOver={(event) => {
                if (!droppable) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = 'move';
                setOver(column.stage);
              }}
              onDragLeave={() => setOver((current) => (current === column.stage ? undefined : current))}
              onDrop={(event) => onDrop(event, column.stage)}
            >
              <header className={view.columnHead}>
                <span className={view.columnTitle}>
                  {column.stageInfo.name}
                  <span className={view.columnCount}>{column.total.toLocaleString('vi-VN')}</span>
                </span>
                <span className={view.columnValue}>{formatMoney(column.totalValue) || formatMoney(0)}</span>
              </header>
              <div className={view.cards}>
                {column.items.length ? (
                  column.items.map((card) => {
                    const owner = personName(people, card.ownerUserId);
                    const overdue = isCloseDateOverdue(card);
                    return (
                      <article
                        key={card.id}
                        className={cx(view.card, dragging?.id === card.id && view.cardDragging)}
                        draggable={canWrite && !card.readOnly && !isClosedStage(column.stageInfo)}
                        aria-label={card.name}
                        onDragStart={(event) => {
                          event.dataTransfer.effectAllowed = 'move';
                          event.dataTransfer.setData('text/plain', card.id);
                          setDragging({ id: card.id, from: column.stage });
                        }}
                        onDragEnd={() => {
                          setDragging(undefined);
                          setOver(undefined);
                        }}
                        onClick={() => onOpen(card.id)}
                        onKeyDown={(event) => event.key === 'Enter' && onOpen(card.id)}
                        tabIndex={0}
                      >
                        <span className={view.cardName}>{card.name}</span>
                        <span className={view.cardCustomer}>{card.customerName}</span>
                        <span className={view.cardRow}>
                          <span className={view.cardValue}>{formatMoney(card.expectedValue) || 'Chưa có giá trị'}</span>
                          {card.expectedCloseDate ? (
                            <span className={cx(view.cardDate, overdue && view.cardDateOverdue)} title={overdue ? 'Đã qua ngày chốt dự kiến' : 'Ngày chốt dự kiến'}>
                              <CalendarClock size={12} aria-hidden /> {formatDisplayDate(card.expectedCloseDate)}
                            </span>
                          ) : null}
                        </span>
                        <span className={view.cardRow}>
                          <span className={view.probability} title={`Xác suất thắng ${card.probability}%`}>
                            <span className={view.probabilityTrack}>
                              <span className={view.probabilityFill} style={{ width: `${Math.max(0, Math.min(100, card.probability))}%` }} />
                            </span>
                            {card.probability}%
                          </span>
                          <span title={owner}>
                            <Avatar name={owner} seed={card.ownerUserId} size={22} />
                          </span>
                        </span>
                      </article>
                    );
                  })
                ) : (
                  <div className={view.columnEmpty}>{dragging && droppable ? 'Thả vào đây' : 'Chưa có dự án'}</div>
                )}
                {column.total > column.items.length ? (
                  <p className={view.columnMore}>Còn {(column.total - column.items.length).toLocaleString('vi-VN')} dự án bán hàng, xem ở dạng bảng.</p>
                ) : null}
              </div>
            </section>
          );
        })}
      </div>
      {pendingMove ? (
        <ConfirmDecision
          title={`Chuyển dự án bán hàng sang ${stageRef(ready, pendingMove.to)?.name ?? pendingMove.to}?`}
          subtitle={pendingMove.card.name}
          confirmLabel="Đồng ý chuyển"
          onClose={() => setPendingMove(undefined)}
          onConfirm={() => confirmMove(pendingMove.card, pendingMove.to)}
        >
          <p className={styles.muted}>Khách hàng: {pendingMove.card.customerName}.</p>
        </ConfirmDecision>
      ) : null}
      {pendingLost ? (
        <LostReasonDialog
          name={pendingLost.card.name}
          stage={stageRef(ready, pendingLost.to)}
          onClose={() => setPendingLost(undefined)}
          onConfirm={async (reason) => {
            await move(pendingLost.card, pendingLost.to, reason);
            setPendingLost(undefined);
          }}
        />
      ) : null}
      {careFor ? <CareSuggestionDialog opportunity={careFor} onClose={() => setCareFor(undefined)} /> : null}
    </>
  );
}
