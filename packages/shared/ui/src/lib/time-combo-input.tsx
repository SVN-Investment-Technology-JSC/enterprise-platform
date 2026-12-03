'use client';

import { Clock } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import styles from './time-combo-input.module.css';

/** Các mốc giờ chọn nhanh (24 giờ), mỗi `stepMinutes` phút: 00:00, 00:30, ... 23:30. */
export function timeOptions(stepMinutes = 30): string[] {
  const out: string[] = [];
  for (let minutes = 0; minutes < 24 * 60; minutes += stepMinutes) {
    out.push(`${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`);
  }
  return out;
}

/** Mốc gần nhất (không nhỏ hơn) với giờ đang nhập, để cuộn danh sách tới đúng chỗ. */
export function nearestTimeOption(options: readonly string[], value: string): string {
  if (!value) return options[0] ?? '';
  return options.find((option) => option >= value) ?? options[options.length - 1] ?? '';
}

/**
 * Chuẩn hoá giờ gõ tay về "HH:mm": nhận "730", "7:30", "7h30", "07.30", "7" (7 giờ). Không hợp lệ (quá 23:59 hay không phải
 * giờ) thì trả null.
 */
export function parseTimeText(raw: string): string | null {
  const text = raw.trim().toLowerCase();
  if (!text) return null;
  let hh: string;
  let mm: string;
  const sep = text.match(/^(\d{1,2})\s*[:h.]\s*(\d{1,2})?$/);
  if (sep) {
    hh = sep[1] as string;
    mm = sep[2] ?? '0';
  } else if (/^\d{1,2}$/.test(text)) {
    hh = text;
    mm = '0';
  } else if (/^\d{3,4}$/.test(text)) {
    hh = text.slice(0, -2);
    mm = text.slice(-2);
  } else {
    return null;
  }
  const h = Number(hh);
  const m = Number(mm);
  if (h > 23 || m > 59) return null;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export interface TimeComboInputProps {
  /** "HH:mm" (24 giờ). */
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  /** Chiều cao ô nhập (px); 38 thẳng hàng với ô chọn ngày và SearchableSelect. */
  height?: number;
  stepMinutes?: number;
  'aria-label'?: string;
}

/**
 * Ô giờ 24 giờ vừa chọn vừa gõ: bấm vào ô (hoặc nút đồng hồ) mở danh sách mốc giờ để chọn một lần bấm; gõ tay cũng được, giá
 * trị chuẩn hoá khi rời ô hoặc nhấn Enter. Mũi tên lên xuống đổi mốc, Escape đóng danh sách, bấm ra ngoài thì đóng.
 */
export function TimeComboInput({ value, onChange, disabled, height = 38, stepMinutes = 30, 'aria-label': ariaLabel }: TimeComboInputProps) {
  const listId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const [draft, setDraft] = useState(value);
  const [open, setOpen] = useState(false);
  const [openUp, setOpenUp] = useState(false);
  const options = useMemo(() => timeOptions(stepMinutes), [stepMinutes]);
  const typed = parseTimeText(draft);
  const target = nearestTimeOption(options, typed ?? value);

  useEffect(() => setDraft(value), [value]);

  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open]);

  // Mở danh sách: cuộn tới mốc đang chọn; mở lên phía trên nếu phía dưới không đủ chỗ.
  useEffect(() => {
    if (!open) return;
    const root = rootRef.current;
    if (root) {
      const rect = root.getBoundingClientRect();
      setOpenUp(window.innerHeight - rect.bottom < 240 && rect.top > 240);
    }
    const list = listRef.current;
    const active = list?.querySelector<HTMLElement>('[data-active="true"]');
    if (list && active) list.scrollTop = active.offsetTop - list.clientHeight / 2 + active.clientHeight / 2;
  }, [open]);

  const commit = () => {
    if (typed) {
      setDraft(typed);
      if (typed !== value) onChange(typed);
    } else {
      setDraft(value);
    }
  };

  const pick = (option: string) => {
    setDraft(option);
    if (option !== value) onChange(option);
    setOpen(false);
  };

  const move = (delta: number) => {
    const next = options[Math.min(options.length - 1, Math.max(0, options.indexOf(target) + delta))];
    if (next) pick(next);
  };

  return (
    <div ref={rootRef} className={styles.root}>
      <input
        type="text"
        inputMode="numeric"
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="none"
        aria-label={ariaLabel}
        aria-invalid={typed === null}
        disabled={disabled}
        placeholder="HH:mm"
        maxLength={5}
        autoComplete="off"
        value={draft}
        className={styles.input}
        style={{ height }}
        onChange={(event) => setDraft(event.target.value)}
        onFocus={() => setOpen(true)}
        onClick={() => setOpen(true)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            commit();
            setOpen(false);
          } else if (event.key === 'Escape') {
            if (open) event.stopPropagation();
            setOpen(false);
          } else if (event.key === 'ArrowDown') {
            event.preventDefault();
            if (open) move(1);
            else setOpen(true);
          } else if (event.key === 'ArrowUp') {
            event.preventDefault();
            if (open) move(-1);
            else setOpen(true);
          }
        }}
      />
      <Clock aria-hidden="true" className={styles.icon} />
      {open && !disabled ? (
        <ul ref={listRef} id={listId} role="listbox" aria-label="Chọn giờ (24 giờ)" className={`${styles.list} ${openUp ? styles.up : styles.down}`}>
          {options.map((option) => {
            const selected = option === (typed ?? value);
            return (
              <li
                key={option}
                role="option"
                aria-selected={selected}
                data-active={option === target ? 'true' : undefined}
                // Giữ tiêu điểm ở ô nhập để blur không chuẩn hoá lại giá trị cũ trước khi chọn.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => pick(option)}
                className={selected ? `${styles.option} ${styles.selected}` : styles.option}
              >
                {option}
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
