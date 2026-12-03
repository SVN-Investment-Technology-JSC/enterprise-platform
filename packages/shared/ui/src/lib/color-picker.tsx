'use client';

import { Pipette } from 'lucide-react';
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import styles from './color-picker.module.css';

/* ------------------------------------------------------------- chuyển đổi màu (hàm thuần) */

export interface Hsv {
  /** 0-360. */
  readonly h: number;
  /** 0-1. */
  readonly s: number;
  /** 0-1. */
  readonly v: number;
}

const HEX6 = /^#[0-9a-f]{6}$/i;

/** "#abc", "abc", "#aabbcc", "aabbcc" → "#aabbcc"; không hợp lệ thì null. */
export function normalizeHex(input: string): string | null {
  const text = input.trim().replace(/^#/, '').toLowerCase();
  if (/^[0-9a-f]{3}$/.test(text)) return `#${[...text].map((c) => c + c).join('')}`;
  if (/^[0-9a-f]{6}$/.test(text)) return `#${text}`;
  return null;
}

export function hexToRgb(hex: string): [number, number, number] {
  const safe = HEX6.test(hex) ? hex : '#000000';
  return [Number.parseInt(safe.slice(1, 3), 16), Number.parseInt(safe.slice(3, 5), 16), Number.parseInt(safe.slice(5, 7), 16)];
}

export function rgbToHex(r: number, g: number, b: number): string {
  const part = (value: number) => Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, '0');
  return `#${part(r)}${part(g)}${part(b)}`;
}

export function rgbToHsv(r: number, g: number, b: number): Hsv {
  const red = r / 255;
  const green = g / 255;
  const blue = b / 255;
  const max = Math.max(red, green, blue);
  const min = Math.min(red, green, blue);
  const delta = max - min;
  let h = 0;
  if (delta > 0) {
    if (max === red) h = ((green - blue) / delta) % 6;
    else if (max === green) h = (blue - red) / delta + 2;
    else h = (red - green) / delta + 4;
    h = (h * 60 + 360) % 360;
  }
  return { h, s: max === 0 ? 0 : delta / max, v: max };
}

export function hsvToRgb({ h, s, v }: Hsv): [number, number, number] {
  const c = v * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = v - c;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
}

export const hexToHsv = (hex: string): Hsv => rgbToHsv(...hexToRgb(hex));
export const hsvToHex = (hsv: Hsv): string => rgbToHex(...hsvToRgb(hsv));

/* ----------------------------------------------------------------------- màu dùng gần đây */

const RECENT_KEY = 'ep_recent_colors_v1';
const RECENT_MAX = 10;

function readRecent(): string[] {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(RECENT_KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string' && HEX6.test(item)).slice(0, RECENT_MAX) : [];
  } catch {
    return [];
  }
}

function rememberColor(hex: string): string[] {
  const next = [hex, ...readRecent().filter((item) => item !== hex)].slice(0, RECENT_MAX);
  try {
    window.localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    /* trình duyệt chặn lưu trữ: chỉ mất danh sách màu gần đây */
  }
  return next;
}

/* ----------------------------------------------------------------------------- thành phần */

interface EyeDropperLike {
  open: () => Promise<{ sRGBHex: string }>;
}

export interface ColorPickerProps {
  /** `#rrggbb`. */
  value: string;
  onChange: (hex: string) => void;
  disabled?: boolean;
  'aria-label': string;
  onFocus?: () => void;
}

/**
 * Bộ chọn màu đầy đủ (hàng triệu màu): vùng kéo thả chọn độ đậm và độ sáng, thanh chọn sắc độ (cầu vồng), ô nhập R-G-B và mã
 * hex, bút chấm màu từ màn hình (trình duyệt có hỗ trợ) và các màu vừa dùng. Thay cho ô chọn màu gốc của trình duyệt, vốn chỉ có
 * bảng màu cố định tuỳ hệ điều hành. Đóng khi bấm ra ngoài hoặc nhấn Esc.
 */
export function ColorPicker({ value, onChange, disabled, 'aria-label': ariaLabel, onFocus }: ColorPickerProps) {
  const safe = HEX6.test(value) ? value.toLowerCase() : '#000000';
  const [open, setOpen] = useState(false);
  const [hsv, setHsv] = useState<Hsv>(() => hexToHsv(safe));
  const [hexDraft, setHexDraft] = useState(safe);
  const [recent, setRecent] = useState<string[]>([]);
  const [openUp, setOpenUp] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const area = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const [rgb0, rgb1, rgb2] = useMemo(() => hexToRgb(safe), [safe]);
  const eyeDropper = typeof window !== 'undefined' && 'EyeDropper' in window;

  // Giá trị từ ngoài đổi (ví dụ bấm "Mặc định"): theo đó; giữ sắc độ khi màu là xám/trắng/đen để thanh sắc độ không nhảy về 0.
  useEffect(() => {
    setHexDraft(safe);
    setHsv((current) => (hsvToHex(current) === safe ? current : (() => { const next = hexToHsv(safe); return next.s === 0 || next.v === 0 ? { ...next, h: current.h } : next; })()));
  }, [safe]);

  useEffect(() => {
    if (!open) return undefined;
    setRecent(readRecent());
    const rect = root.current?.getBoundingClientRect();
    if (rect) setOpenUp(window.innerHeight - rect.bottom < 380 && rect.top > 380);
    const onDown = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  const commit = useCallback(
    (next: Hsv) => {
      setHsv(next);
      const hex = hsvToHex(next);
      setHexDraft(hex);
      if (hex !== safe) onChange(hex);
    },
    [onChange, safe],
  );

  const pickFromArea = (event: ReactPointerEvent<HTMLDivElement>) => {
    const rect = area.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return;
    const s = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    const v = Math.max(0, Math.min(1, 1 - (event.clientY - rect.top) / rect.height));
    commit({ h: hsv.h, s, v });
  };

  const onAreaKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 0.1 : 0.02;
    const delta: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
    const move = delta[event.key];
    if (!move) return;
    event.preventDefault();
    commit({ h: hsv.h, s: Math.max(0, Math.min(1, hsv.s + move[0])), v: Math.max(0, Math.min(1, hsv.v + move[1])) });
  };

  const finish = (hex: string) => setRecent(rememberColor(hex));

  const setChannel = (channel: 0 | 1 | 2, text: string) => {
    const number = Math.max(0, Math.min(255, Number.parseInt(text, 10) || 0));
    const next: [number, number, number] = [rgb0, rgb1, rgb2];
    next[channel] = number;
    const hex = rgbToHex(...next);
    setHsv(rgbToHsv(...next));
    setHexDraft(hex);
    onChange(hex);
  };

  const applyHex = (text: string) => {
    setHexDraft(text);
    const hex = normalizeHex(text);
    if (hex) {
      setHsv(hexToHsv(hex));
      if (hex !== safe) onChange(hex);
    }
  };

  const pickWithEyeDropper = async () => {
    try {
      const Ctor = (window as unknown as { EyeDropper: new () => EyeDropperLike }).EyeDropper;
      const result = await new Ctor().open();
      const hex = normalizeHex(result.sRGBHex);
      if (hex) {
        setHsv(hexToHsv(hex));
        setHexDraft(hex);
        onChange(hex);
        finish(hex);
      }
    } catch {
      /* người dùng huỷ chọn */
    }
  };

  const hueColor = hsvToHex({ h: hsv.h, s: 1, v: 1 });
  return (
    <div ref={root} className={styles.root}>
      <div className={styles.trigger}>
        <button
          type="button"
          className={styles.swatch}
          style={{ background: safe }}
          aria-label={ariaLabel}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={panelId}
          disabled={disabled}
          onFocus={onFocus}
          onClick={() => setOpen((current) => !current)}
        />
        <input
          className={styles.hexInput}
          aria-label={`${ariaLabel} (mã màu)`}
          value={hexDraft}
          maxLength={7}
          spellCheck={false}
          disabled={disabled}
          aria-invalid={normalizeHex(hexDraft) === null}
          onFocus={onFocus}
          onChange={(event) => applyHex(event.target.value)}
          onBlur={() => setHexDraft(safe)}
        />
      </div>
      {open && !disabled ? (
        <div id={panelId} role="dialog" aria-label={`Chọn màu: ${ariaLabel}`} className={`${styles.panel} ${openUp ? styles.up : styles.down}`}>
          <div
            ref={area}
            className={styles.area}
            style={{ backgroundColor: hueColor }}
            role="slider"
            tabIndex={0}
            aria-label="Độ đậm (ngang) và độ sáng (dọc)"
            aria-valuetext={`đậm ${Math.round(hsv.s * 100)}%, sáng ${Math.round(hsv.v * 100)}%`}
            aria-valuenow={Math.round(hsv.v * 100)}
            onKeyDown={onAreaKey}
            onKeyUp={() => finish(safe)}
            onPointerDown={(event) => {
              event.currentTarget.setPointerCapture(event.pointerId);
              pickFromArea(event);
            }}
            onPointerMove={(event) => {
              if (event.currentTarget.hasPointerCapture(event.pointerId)) pickFromArea(event);
            }}
            onPointerUp={(event) => {
              if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
              finish(safe);
            }}
          >
            <span className={styles.thumb} style={{ left: `${hsv.s * 100}%`, top: `${(1 - hsv.v) * 100}%`, background: safe }} />
          </div>
          <input
            type="range"
            className={styles.hue}
            min={0}
            max={360}
            step={1}
            value={Math.round(hsv.h)}
            aria-label="Sắc độ (màu cầu vồng)"
            onChange={(event) => commit({ h: Number(event.target.value), s: hsv.s || 0.0001, v: hsv.v || 0.0001 })}
            onPointerUp={() => finish(safe)}
          />
          <div className={styles.channels}>
            {([['R', rgb0], ['G', rgb1], ['B', rgb2]] as const).map(([label, current], index) => (
              <label key={label} className={styles.channel}>
                <span>{label}</span>
                <input type="number" min={0} max={255} value={current} aria-label={`Kênh ${label} (0-255)`} onChange={(event) => setChannel(index as 0 | 1 | 2, event.target.value)} onBlur={() => finish(safe)} />
              </label>
            ))}
            {eyeDropper ? (
              <button type="button" className={styles.eye} title="Chấm màu từ màn hình" aria-label="Chấm màu từ màn hình" onClick={() => void pickWithEyeDropper()}>
                <Pipette size={16} aria-hidden />
              </button>
            ) : null}
          </div>
          {recent.length > 0 ? (
            <div className={styles.recent} role="group" aria-label="Màu dùng gần đây">
              {recent.map((color) => (
                <button
                  key={color}
                  type="button"
                  className={color === safe ? `${styles.recentSwatch} ${styles.recentActive}` : styles.recentSwatch}
                  style={{ background: color }}
                  title={color}
                  aria-label={`Màu ${color}`}
                  onClick={() => {
                    setHsv(hexToHsv(color));
                    setHexDraft(color);
                    onChange(color);
                  }}
                />
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
