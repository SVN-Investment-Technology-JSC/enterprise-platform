'use client';

import type {
  AssistantBriefReady,
  AssistantBriefRequest,
  AssistantBriefResponse,
} from '@enterprise-platform/contracts-assistant';
import { AppIcon, authFetch } from '@enterprise-platform/shared-ui';
import { useEffect, useRef, useState } from 'react';
import styles from './assistant-brief.module.scss';
import { loadAssistantEnabled } from './assistant-launcher';
import { AssistantFallback } from './shell-icons';

/** Trợ lý soạn quá lâu thì thôi hỏi lại. */
const GIVE_UP_MS = 90_000;
/** Số mã tối đa của một lời gọi (`AssistantBriefRequest`). */
const MAX_IDS = 500;

/** Một đơn màn hình đang tính là của người dùng; mọi số trong popover tính từ đây. */
export interface AssistantBriefRow {
  readonly id: string;
  readonly minutes: number;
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
  `${rows.length} đơn · ${hours(rows.reduce((sum, row) => sum + row.minutes, 0))}`;

async function askBrief(key: string, ids: readonly string[]): Promise<AssistantBriefResponse> {
  const body: AssistantBriefRequest = { ids: ids.slice(0, MAX_IDS) };
  try {
    const response = await authFetch(`/api/assistant/v1/briefs/${encodeURIComponent(key)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (response.ok) return (await response.json()) as AssistantBriefResponse;
  } catch {
    /* mất mạng, phản hồi hỏng: báo như máy AI lỗi */
  }
  return { status: 'unavailable' };
}

/**
 * Nút Trợ lý của một danh sách đơn chờ và popover kết quả: đơn gom theo nhóm, đơn có cảnh báo.
 *
 * Chỉ gọi Trợ lý khi người dùng mở popover. Trợ lý trả mã đơn của từng nhóm; số đơn, số giờ tính từ `items`, nên đơn vừa
 * duyệt xong tự rời nhóm mà không phải hỏi lại.
 */
export function AssistantBrief({ briefKey, items, minItems, onSelect, onOpen }: AssistantBriefProps) {
  const [enabled, setEnabled] = useState(false);
  const [open, setOpen] = useState(false);
  const [brief, setBrief] = useState<AssistantBriefReady>();
  const [notice, setNotice] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const itemsRef = useRef(items);
  itemsRef.current = items;

  useEffect(() => {
    void loadAssistantEnabled().then(setEnabled);
  }, []);

  // Mở popover thì hỏi, đang soạn thì hỏi lại; đóng thì dừng. Kết quả lần trước vẫn hiện trong lúc chờ.
  useEffect(() => {
    if (!open) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = Date.now() + GIVE_UP_MS;
    const ask = async () => {
      const ids = itemsRef.current.map((item) => item.id);
      const next = await askBrief(briefKey, ids);
      if (!active) return;
      if (next.status === 'ready') setBrief(next);
      else if (next.status === 'skipped') setNotice('Không đủ đơn để gom nhóm');
      else if (next.status === 'pending' && Date.now() + next.retryAfterMs < deadline)
        timer = setTimeout(ask, next.retryAfterMs);
      else setNotice('Trợ lý chưa gom được nhóm');
    };
    setNotice('Đang gom nhóm…');
    void ask();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [open, briefKey]);

  useEffect(() => {
    if (!open) return;
    popoverRef.current?.focus();
    const onMouseDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      buttonRef.current?.focus();
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  // Đang xem mà số đơn tụt dưới mức thì giữ nút tới khi đóng popover.
  if (!enabled || (items.length < minItems && !open)) return null;

  /** Đóng popover, trả focus về nút, rồi mới giao việc cho màn hình. */
  const leave = (then: () => void) => {
    setOpen(false);
    buttonRef.current?.focus();
    then();
  };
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
    return row ? [{ ...flag, label: row.label }] : [];
  });
  /** Đơn có cảnh báo không chọn chung theo nhóm, người dùng mở riêng từng đơn. */
  const selectable = (rows: readonly AssistantBriefRow[]) =>
    rows.map((row) => row.id).filter((id) => !flags.some((flag) => flag.id === id));

  return (
    <div ref={rootRef} className={styles.root}>
      <button
        ref={buttonRef}
        type="button"
        className={styles.button}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <AppIcon slot="header.assistant" fallback={AssistantFallback} className={styles.icon} />
        Trợ lý
      </button>
      {open ? (
        <div ref={popoverRef} role="dialog" aria-label="Trợ lý" tabIndex={-1} className={styles.popover}>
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
              <span className={styles.totals}>
                ghi {hours(flag.stated)}, đăng ký {hours(flag.actual)}
              </span>{' '}
              <span className={styles.warning}>{flag.text}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
