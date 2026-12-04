'use client';

import type {
  AssistantBriefReady,
  AssistantBriefRequest,
  AssistantBriefResponse,
} from '@enterprise-platform/contracts-assistant';
import { useEffect, useRef, useState } from 'react';
import { AssistantPopover, askAssistant } from './assistant-popover';
import styles from './assistant-popover.module.scss';

/** Số mã tối đa của một lời gọi (`AssistantBriefRequest`). */
const MAX_IDS = 500;

/** Một đơn màn hình đang tính là của người dùng; mọi số trong popover tính từ đây. */
export interface AssistantBriefRow {
  readonly id: string;
  /** Danh sách không tính giờ thì bỏ trống: chỉ hiện số đơn. */
  readonly minutes?: number;
  /** Tên hiện ở phần đơn có cảnh báo, ví dụ người gửi. */
  readonly label: string;
}

export interface AssistantBriefProps {
  readonly briefKey: string;
  readonly items: readonly AssistantBriefRow[];
  /** Ít đơn hơn mức này thì không hiện nút. */
  readonly minItems: number;
  readonly onSelect: (ids: readonly string[]) => void;
  readonly onOpen: (id: string) => void;
}

const hours = (minutes: number) => `${(minutes / 60).toLocaleString('vi-VN', { maximumFractionDigits: 2 })} giờ`;

const totals = (rows: readonly AssistantBriefRow[]) =>
  rows.some((row) => row.minutes !== undefined)
    ? `${rows.length} đơn · ${hours(rows.reduce((sum, row) => sum + (row.minutes ?? 0), 0))}`
    : `${rows.length} đơn`;

/**
 * Nút Trợ lý của một danh sách đơn chờ và popover kết quả: đơn gom theo nhóm, đơn có cảnh báo.
 *
 * Chỉ gọi Trợ lý khi người dùng mở popover. Trợ lý trả mã đơn của từng nhóm; số đơn, số giờ tính từ `items`, nên đơn vừa
 * duyệt xong tự rời nhóm mà không phải hỏi lại.
 */
export function AssistantBrief({ briefKey, items, minItems, onSelect, onOpen }: AssistantBriefProps) {
  const [open, setOpen] = useState(false);
  const [brief, setBrief] = useState<AssistantBriefReady>();
  const [notice, setNotice] = useState('');
  const itemsRef = useRef(items);
  itemsRef.current = items;

  // Mở popover thì hỏi; đóng thì dừng. Kết quả lần trước vẫn hiện trong lúc chờ.
  useEffect(() => {
    if (!open) return;
    setNotice('Đang gom nhóm…');
    const request = (): AssistantBriefRequest => ({ ids: itemsRef.current.slice(0, MAX_IDS).map((item) => item.id) });
    return askAssistant<AssistantBriefResponse>(`briefs/${encodeURIComponent(briefKey)}`, request, (reply) => {
      if (reply.status === 'ready') setBrief(reply);
      else setNotice(reply.status === 'skipped' ? 'Không đủ đơn để gom nhóm' : 'Trợ lý chưa gom được nhóm');
    });
  }, [open, briefKey]);

  const grouped = new Set(brief?.groups.flatMap((group) => group.ids));
  const groups = [
    ...(brief?.groups ?? []).map((group) => ({
      label: group.label,
      rows: items.filter((item) => group.ids.includes(item.id)),
    })),
    { label: 'Chưa xếp', rows: items.filter((item) => !grouped.has(item.id)) },
  ].filter((group) => group.rows.length > 0);
  const flags = (brief?.flags ?? []).flatMap((flag) => {
    const row = items.find((item) => item.id === flag.id);
    return row ? [{ ...flag, label: row.label, timed: row.minutes !== undefined }] : [];
  });
  /** Đơn có cảnh báo không chọn chung theo nhóm, người dùng mở riêng từng đơn. */
  const selectable = (rows: readonly AssistantBriefRow[]) =>
    rows.map((row) => row.id).filter((id) => !flags.some((flag) => flag.id === id));

  return (
    <AssistantPopover
      label="Trợ lý"
      title="Trợ lý"
      available={items.length >= minItems}
      open={open}
      onOpenChange={setOpen}
    >
      {(leave) => (
        <>
          <p role="status" className={styles.head}>
            {brief ? (
              <>
                <strong>{brief.title}</strong> <span className={styles.totals}>{totals(items)}</span>
              </>
            ) : (
              notice
            )}
          </p>
          {brief
            ? groups.map((group, index) => (
                <button
                  key={index}
                  type="button"
                  className={styles.row}
                  disabled={selectable(group.rows).length === 0}
                  onClick={() => leave(() => onSelect(selectable(group.rows)))}
                >
                  <span className={styles.label}>{group.label}</span>{' '}
                  <span className={styles.totals}>{totals(group.rows)}</span>
                </button>
              ))
            : null}
          {flags.map((flag) => (
            <button
              key={flag.id}
              type="button"
              className={`${styles.row} ${styles.flag}`}
              onClick={() => leave(() => onOpen(flag.id))}
            >
              <span className={styles.label}>{flag.label}</span>{' '}
              {flag.timed ? (
                <span className={styles.totals}>
                  ghi {hours(flag.stated)}, đăng ký {hours(flag.actual)}
                </span>
              ) : null}{' '}
              <span className={styles.warning}>{flag.text}</span>
            </button>
          ))}
        </>
      )}
    </AssistantPopover>
  );
}
