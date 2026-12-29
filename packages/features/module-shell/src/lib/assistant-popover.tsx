'use client';

import type {
  AssistantBriefResponse,
  AssistantExtractResponse,
  AssistantOutlineInput,
  AssistantOutlineRequest,
  AssistantOutlineResponse,
  AssistantSummaryResponse,
} from '@enterprise-platform/contracts-assistant';
import { AppIcon, authFetch } from '@enterprise-platform/shared-ui';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { loadAssistantEnabled } from './assistant-launcher';
import styles from './assistant-popover.module.scss';
import { AssistantFallback } from './shell-icons';

/** Trợ lý soạn quá lâu thì thôi hỏi lại. */
const GIVE_UP_MS = 90_000;

/** Nội dung đứng yên ngần này mới tự hỏi: lướt qua màn hình thì không hỏi, trao đổi đang dồn dập thì chờ ngớt. */
const SETTLED_MS = 1_500;
const CHANGED_MS = 20_000;

const UNAVAILABLE = { status: 'unavailable' } as const;

async function post<TReply>(path: string, body: () => unknown): Promise<TReply | typeof UNAVAILABLE> {
  try {
    const response = await authFetch(`/api/assistant/v1/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(await body()),
    });
    if (response.ok) return (await response.json()) as TReply;
  } catch {
    /* mất mạng, không có đủ thân để hỏi, phản hồi hỏng: báo như máy AI lỗi */
  }
  return UNAVAILABLE;
}

/** Hỏi Trợ lý, đang soạn thì hỏi lại; `onReply` chỉ nhận câu trả lời cuối. Trả về hàm dừng. */
export function askAssistant<TReply extends AssistantBriefResponse | AssistantSummaryResponse>(
  path: string,
  body: () => unknown,
  onReply: (reply: TReply | typeof UNAVAILABLE) => void,
): () => void {
  let active = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = Date.now() + GIVE_UP_MS;
  const ask = async () => {
    const reply = await post<TReply>(path, body);
    if (!active) return;
    if (reply.status !== 'pending') onReply(reply);
    else if (Date.now() + reply.retryAfterMs < deadline) timer = setTimeout(ask, reply.retryAfterMs);
    else onReply(UNAVAILABLE);
  };
  void ask();
  return () => {
    active = false;
    clearTimeout(timer);
  };
}

/** Đọc chứng từ có thể tốn hai lượt AI (lớp chữ rồi ảnh trang) nên chờ lâu hơn hỏi thường. */
const FILE_GIVE_UP_MS = 180_000;
/** Tài liệu dài: chờ lượt rồi viết cả dàn ý. */
const OUTLINE_GIVE_UP_MS = 360_000;
const FILE_RETRY_MS = 4_000;
const REF = /^[0-9a-f]{64}$/;

async function send(path: string, init: RequestInit): Promise<unknown> {
  try {
    const response = await authFetch(`/api/assistant/v1/${path}`, { method: 'POST', ...init });
    if (response.ok) return await response.json();
  } catch {
    /* mất mạng, phản hồi hỏng: báo như máy AI lỗi */
  }
  return UNAVAILABLE;
}

type FinalReply<TReply> = Exclude<TReply, { status: 'pending' }> | typeof UNAVAILABLE;

/**
 * Gửi lượt đầu bằng `first`, đang đọc thì hỏi lại bằng `{ ref }` ở `POST /api/assistant/v1/{path}`. Lỗi, phản hồi sai khung,
 * đang đọc mà không có `ref`, hay quá `giveUpMs` đều thành `unavailable`; lượt đầu không bao giờ gửi lại. Trả về hàm dừng: huỷ
 * yêu cầu đang gửi và không báo gì nữa.
 */
function askUntilDone<TReply>(
  path: string,
  first: (signal: AbortSignal) => Promise<unknown>,
  onReply: (reply: FinalReply<TReply>) => void,
  giveUpMs: number,
): () => void {
  let active = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let ref: string | undefined;
  // Dừng (gỡ tệp, lưu phiếu, rời form) thì huỷ luôn yêu cầu đang gửi, không chỉ bỏ câu trả lời.
  const abort = new AbortController();
  const deadline = Date.now() + giveUpMs;
  const finish = (reply: FinalReply<TReply>) => {
    if (active) onReply(reply);
    active = false;
  };
  const handle = (reply: unknown): void => {
    if (!active) return;
    const status = typeof reply === 'object' && reply !== null ? (reply as { status?: unknown }).status : undefined;
    if (status !== 'pending') {
      finish(typeof status === 'string' ? (reply as FinalReply<TReply>) : UNAVAILABLE);
      return;
    }
    const pending = reply as { retryAfterMs?: unknown; ref?: unknown };
    if (typeof pending.ref === 'string' && REF.test(pending.ref)) ref = pending.ref;
    const wait = typeof pending.retryAfterMs === 'number' && pending.retryAfterMs > 0 ? pending.retryAfterMs : FILE_RETRY_MS;
    const known = ref;
    if (!known || Date.now() + wait >= deadline) {
      finish(UNAVAILABLE);
      return;
    }
    timer = setTimeout(() => {
      void send(path, {
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ref: known }),
        signal: abort.signal,
      }).then(handle);
    }, wait);
  };
  void first(abort.signal).then(handle);
  return () => {
    active = false;
    clearTimeout(timer);
    abort.abort();
  };
}

/** Thân multipart có trường `file`. Không đặt content-type khi gửi: trình duyệt tự ghi boundary. */
function fileForm(file: Blob): FormData {
  const form = new FormData();
  form.append('file', file, file instanceof File ? file.name : 'file');
  return form;
}

/**
 * Gửi thẳng một tệp chưa lưu cho Trợ lý đọc (`POST /api/assistant/v1/{path}/upload`, multipart, trường `file`). Không ghi gì vào
 * phân hệ. Trả về hàm dừng.
 */
export function askAssistantFile<TReply extends AssistantExtractResponse = AssistantExtractResponse>(
  path: string,
  file: Blob,
  onReply: (reply: FinalReply<TReply>) => void,
  options: { readonly giveUpMs?: number } = {},
): () => void {
  const form = fileForm(file);
  return askUntilDone<TReply>(path, (signal) => send(`${path}/upload`, { body: form, signal }), onReply, options.giveUpMs ?? FILE_GIVE_UP_MS);
}

/** Câu trả lời cuối khi Trợ lý đọc tài liệu dài. */
export type AssistantOutlineReply = FinalReply<AssistantOutlineResponse>;

/**
 * Nhờ Trợ lý đọc một tài liệu dài thành dàn ý theo khai báo `key` (`defineAssistantOutlines`). `file` là tệp chưa lưu, hoặc đường vé
 * tải của tệp đã lưu; bỏ trống thì chỉ đọc `input.text`. Không ghi gì vào phân hệ. Trả về hàm dừng.
 */
export function askAssistantOutline(
  key: string,
  source: { readonly file?: Blob | string; readonly input: AssistantOutlineInput },
  onReply: (reply: AssistantOutlineReply) => void,
): () => void {
  const path = `outlines/${key}`;
  const { file, input } = source;
  const first = (signal: AbortSignal) => {
    if (file instanceof Blob) {
      const form = fileForm(file);
      form.append('input', JSON.stringify(input));
      return send(`${path}/upload`, { body: form, signal });
    }
    const body: AssistantOutlineRequest = file ? { file, input } : { input };
    return send(path, { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal });
  };
  return askUntilDone<AssistantOutlineResponse>(path, first, onReply, OUTLINE_GIVE_UP_MS);
}

/**
 * Lượt hỏi Trợ lý của một màn hình: tự tăng khi có nội dung để đọc và mỗi khi `content` đổi, không chờ người dùng bấm.
 * `content` bỏ trống là chưa có gì để đọc. Trả về lượt hiện tại (0 là chưa hỏi) và hàm hỏi ngay.
 */
export function useAssistantTurn(content: string | undefined): readonly [number, () => void] {
  const [turn, setTurn] = useState(0);
  const asked = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const ask = useCallback(() => {
    clearTimeout(timer.current);
    asked.current = true;
    setTurn((current) => current + 1);
  }, []);
  useEffect(() => {
    if (content === undefined) return;
    let active = true;
    void loadAssistantEnabled().then((enabled) => {
      if (active && enabled) timer.current = setTimeout(ask, asked.current ? CHANGED_MS : SETTLED_MS);
    });
    return () => {
      active = false;
      clearTimeout(timer.current);
    };
  }, [content, ask]);
  return [turn, ask];
}

/** Chỗ của popover theo nút (`start`: thẳng mép trái của nút), luôn nằm trong màn hình. */
function placeBy(button: HTMLElement, width: number, start: boolean) {
  const { left, right, top, bottom } = button.getBoundingClientRect();
  const screen = { width: document.documentElement.clientWidth, height: window.innerHeight };
  const below = screen.height - bottom;
  const upward = below < 280 && top > below;
  return {
    left: `${Math.max(8, Math.min(start ? left : right - width, screen.width - width - 8))}px`,
    top: upward ? 'auto' : `${bottom + 6}px`,
    bottom: upward ? `${screen.height - top + 6}px` : 'auto',
    maxHeight: `${Math.min(480, screen.height * 0.6, (upward ? top : below) - 14)}px`,
  };
}

export interface AssistantPopoverProps {
  readonly label: string;
  /** Tên popover cho trình đọc màn hình. */
  readonly title: string;
  /** Nút nhỏ đặt cạnh tiêu đề. */
  readonly compact?: boolean;
  /** Điều Trợ lý vừa đọc được, hiện thẳng trên nút. */
  readonly report?: { readonly text: string; readonly more?: string };
  /** Có đủ nội dung để hiện nút. Đang mở thì giữ nút tới khi đóng popover. */
  readonly available: boolean;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** `leave`: đóng popover, trả focus về nút, rồi mới giao việc cho màn hình. */
  readonly children: (leave: (then: () => void) => void) => ReactNode;
}

/** Nút Trợ lý của một màn hình và popover kết quả. Công ty chưa bật Trợ lý thì không hiện gì. */
export function AssistantPopover({
  label,
  title,
  compact = false,
  report,
  available,
  open,
  onOpenChange,
  children,
}: AssistantPopoverProps) {
  const [enabled, setEnabled] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void loadAssistantEnabled().then(setEnabled);
  }, []);

  useLayoutEffect(() => {
    const button = buttonRef.current;
    const popover = popoverRef.current;
    if (!open || !button || !popover) return;
    // Lớp trên cùng của trình duyệt: hộp thoại, ngăn kéo hay vùng cuộn chứa nút không cắt mất popover.
    popover.showPopover?.();
    const place = () => void Object.assign(popover.style, placeBy(button, popover.offsetWidth, compact));
    place();
    popover.focus();
    const onMouseDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) onOpenChange(false);
    };
    // Bắt trước để Esc chỉ đóng popover, không đóng luôn hộp thoại chứa nút.
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      onOpenChange(false);
      button.focus();
    };
    document.addEventListener('mousedown', onMouseDown, true);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      document.removeEventListener('mousedown', onMouseDown, true);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open, onOpenChange, compact]);

  if (!enabled || (!available && !open)) return null;

  return (
    <div ref={rootRef} className={[styles.root, compact && styles.compact, report && styles.report].filter(Boolean).join(' ')}>
      <button
        ref={buttonRef}
        type="button"
        className={styles.button}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => onOpenChange(!open)}
      >
        <AppIcon slot="header.assistant" fallback={AssistantFallback} className={styles.icon} />
        <span className={styles.name}>{label}</span>
        {report ? (
          <>
            {' '}
            <span className={styles.said}>{report.text}</span> {report.more ? <strong>{report.more}</strong> : null}
          </>
        ) : null}
      </button>
      {open ? (
        <div
          ref={popoverRef}
          popover="manual"
          role="dialog"
          aria-label={title}
          tabIndex={-1}
          className={styles.popover}
        >
          {children((then) => {
            onOpenChange(false);
            buttonRef.current?.focus();
            then();
          })}
        </div>
      ) : null}
    </div>
  );
}
