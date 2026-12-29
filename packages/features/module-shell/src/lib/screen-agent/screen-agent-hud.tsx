'use client';

import type { AssistantScreenStatus } from '@enterprise-platform/contracts-assistant';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import styles from './screen-agent-hud.module.scss';
import type { ScreenConfirmRect, ScreenConfirmRequest, ScreenHudState } from './screen-agent-types';
import { GREET_MS, useAskIsland, type AskIslandMode } from './use-ask-island';

const PILL_HEIGHT = 44;
const PILL_MAX_WIDTH = 420;
const CARD_WIDTH = 360;
const EDGE = 12;
const LABEL_GAP = 10;
/** Thời gian giữ kết quả trên màn hình; nội dung dài (câu hỏi, lỗi) giữ lâu hơn để kịp đọc. */
const RESULT_MS = 3200;
const RESULT_LONG_MS = 10_000;
const LEAVE_MS = 260;
/** Câu hỏi hoặc lỗi dài hơn mức này không vừa viên thuốc: nở sẵn để đọc được. */
const LONG_RESULT_LENGTH = 52;
const REST_SIZE: IslandSize = { width: 84, height: 14 };
const REST_HOVER_SIZE: IslandSize = { width: 108, height: 20 };
const GREETING = 'Bạn đang cần trợ giúp?';
const MAX_REQUEST_LENGTH = 1000;

export interface ScreenAgentHudProps {
  readonly state: ScreenHudState | null;
  /** Kết quả phiên vừa kết thúc; hiện một lúc rồi viên thuốc tự thu lại. */
  readonly outcome?: AssistantScreenStatus | null;
  /** Biểu tượng Trợ lý trong vòng tròn trắng. */
  readonly icon?: ReactNode;
  readonly onStop: () => void;
  readonly onOpenChat: () => void;
  readonly onConfirmDecision: (confirmId: string, approved: boolean) => void;
  /** Nhận yêu cầu mới gõ ngay trên trang; vắng thì viên thuốc chỉ hiện khi có phiên chạy. */
  readonly onAsk?: (request: string) => void;
  /** Có khi `outcome` là câu Trợ lý hỏi lại: thẻ kết quả có ô trả lời và chờ tới khi người dùng trả lời hoặc đóng. */
  readonly onReply?: (answer: string) => void;
}

type IslandContent =
  | { readonly kind: 'idle'; readonly mode: AskIslandMode }
  | { readonly kind: 'run'; readonly state: ScreenHudState }
  | { readonly kind: 'result'; readonly outcome: AssistantScreenStatus };

/** Giữ nguyên tham chiếu theo từng trạng thái để không dựng lại viên thuốc khi khung cha vẽ lại. */
const IDLE_CONTENT: Readonly<Record<AskIslandMode, IslandContent>> = {
  rest: { kind: 'idle', mode: 'rest' },
  greet: { kind: 'idle', mode: 'greet' },
  ask: { kind: 'idle', mode: 'ask' },
};

interface IslandSize {
  readonly width: number;
  readonly height: number;
}

const useIsomorphicLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

function viewportWidth(): number {
  return typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : 1024;
}

function viewportHeight(): number {
  return typeof window !== 'undefined' && window.innerHeight > 0 ? window.innerHeight : 768;
}

/** Nút sắp bấm nằm dưới thẻ xác nhận thì hạ thẻ xuống dưới nút đó; bình thường thì ở sát đỉnh (theo CSS). */
function topAvoiding(rect: ScreenConfirmRect | undefined, size: IslandSize | null): number | undefined {
  if (!rect || !size) return undefined;
  const left = (viewportWidth() - size.width) / 2 - EDGE;
  const right = left + size.width + EDGE * 2;
  const overlaps = rect.top < size.height + EDGE * 2 && rect.left < right && rect.left + rect.width > left;
  if (!overlaps) return undefined;
  const below = rect.top + rect.height + EDGE;
  return below + size.height <= viewportHeight() - EDGE ? Math.round(below) : undefined;
}

function resultStatusLabel(status: AssistantScreenStatus['status']): string {
  if (status === 'completed') return 'Đã xong';
  return status === 'stopped' ? 'Đã dừng' : 'Không hoàn tất được';
}

function ResultIcon({ status }: { readonly status: AssistantScreenStatus['status'] }) {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true" className={styles.resultIcon} data-status={status}>
      {status === 'completed' ? <path d="M4.5 10.5l3.6 3.6 7.4-8" /> : null}
      {status === 'stopped' ? <path d="M7 6v8M13 6v8" /> : null}
      {status === 'error' ? <path d="M10 5v6M10 14.4v.2" /> : null}
    </svg>
  );
}

function ConfirmBody({
  confirm,
  onDecision,
}: {
  readonly confirm: ScreenConfirmRequest;
  readonly onDecision: ScreenAgentHudProps['onConfirmDecision'];
}) {
  const destructive = confirm.risk === 'destructive';
  return (
    <div role="alertdialog" aria-modal="false" aria-label="Xác nhận thao tác Trợ lý" className={styles.bodyInner}>
      <p className={styles.bodyTitle}>
        {{ select: 'Trợ lý sắp chọn ', input: 'Trợ lý sắp nhập vào ', click: 'Trợ lý sắp bấm ' }[confirm.action]}
        <strong>{confirm.label}</strong>
      </p>
      <p className={styles.bodyNote}>
        {destructive ? 'Có thể xoá, huỷ hoặc duyệt dữ liệu' : 'Có thể lưu hoặc gửi thay đổi'}
      </p>
      <div className={styles.actions}>
        <button type="button" className={styles.secondaryButton} onClick={() => onDecision(confirm.id, false)}>
          Dừng lại
        </button>
        <button
          type="button"
          className={destructive ? styles.dangerButton : styles.primaryButton}
          onClick={() => onDecision(confirm.id, true)}
        >
          {{ select: 'Cho phép chọn', input: 'Cho phép nhập', click: 'Cho phép bấm' }[confirm.action]}
        </button>
      </div>
    </div>
  );
}

interface RequestFormProps {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onSubmit: (value: string) => void;
}

/** Ô gõ yêu cầu hoặc câu trả lời: Enter gửi, Shift+Enter xuống dòng. */
function RequestForm({ label, value, onChange, onSubmit }: RequestFormProps) {
  const inputRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => inputRef.current?.focus({ preventScroll: true }), []);
  const text = value.trim();
  return (
    <form
      className={styles.form}
      onSubmit={(event) => {
        event.preventDefault();
        if (text) onSubmit(text);
      }}
    >
      <textarea
        ref={inputRef}
        className={styles.input}
        rows={1}
        maxLength={MAX_REQUEST_LENGTH}
        aria-label={label}
        placeholder={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          // Đang ghép dấu tiếng Việt (IME) thì Enter là để chốt chữ, chưa phải gửi.
          if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
          event.preventDefault();
          event.currentTarget.form?.requestSubmit();
        }}
      />
      <button type="submit" className={styles.sendButton} aria-label="Gửi" title="Gửi (Enter)" disabled={!text}>
        <svg viewBox="0 0 20 20" aria-hidden="true">
          <path d="M10 15.5v-11M5 9.5l5-5 5 5" />
        </svg>
      </button>
    </form>
  );
}

/**
 * Viên thuốc của Trợ lý thao tác màn hình, kiểu Dynamic Island ở giữa đỉnh màn hình. Lúc rảnh: vạch nhỏ sát đỉnh, vào trang
 * thì chào, bấm vào thì nở thành ô nhập yêu cầu. Lúc chạy: co giãn theo nội dung; nở thành thẻ khi rê chuột, khi cần xác nhận
 * (Confirm Gate), khi kết quả dài hoặc khi Trợ lý hỏi lại; xong việc thì hiện kết quả rồi thu lại.
 * Nằm trên lớp phủ `SimulatorMask` (`z-index: 2147483647`) và gắn `data-page-agent-ignore` để Trợ lý không tự bấm vào nó;
 * lúc Trợ lý xét nút sắp bấm thì trong suốt với phép dò (xem `withHudHitThrough`).
 */
export function ScreenAgentHud({
  state,
  outcome = null,
  icon,
  onStop,
  onOpenChat,
  onConfirmDecision,
  onAsk,
  onReply,
}: ScreenAgentHudProps) {
  const isActive = state !== null && (state.status === 'running' || state.status === 'confirming');

  // Bắt phím Esc ở pha capture để dừng ngay cả khi lớp phủ đang chặn sự kiện bàn phím.
  useEffect(() => {
    if (!isActive) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      onStop();
    };
    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true });
  }, [isActive, onStop]);

  // Nội dung đang có; hết nội dung thì giữ bản cuối trong lúc thu lại.
  const [dismissed, setDismissed] = useState<AssistantScreenStatus | null>(null);
  const [shown, setShown] = useState<IslandContent | null>(null);
  const session = useMemo<IslandContent | null>(() => {
    if (isActive && state) return { kind: 'run', state };
    return outcome && outcome !== dismissed ? { kind: 'result', outcome } : null;
  }, [isActive, state, outcome, dismissed]);
  const { mode, open: openAsk, close: closeAsk } = useAskIsland(onAsk !== undefined, session !== null);
  const live = session ?? (onAsk ? IDLE_CONTENT[mode] : null);
  if (live && live !== shown) setShown(live);

  const hasLive = live !== null;
  useEffect(() => {
    if (hasLive) return;
    const timer = setTimeout(() => setShown(null), LEAVE_MS);
    return () => clearTimeout(timer);
  }, [hasLive]);
  const content = live ?? shown;

  const dismissOutcome = useCallback(() => setDismissed(outcome), [outcome]);

  // Yêu cầu đã gõ giữ lại tới khi làm xong: gặp lỗi hoặc bấm dừng thì mở ra gửi lại được, không phải gõ lại.
  const [draft, setDraft] = useState('');
  const [settled, setSettled] = useState<AssistantScreenStatus | null>(null);
  if (outcome !== settled) {
    setSettled(outcome);
    if (outcome?.status === 'completed') setDraft('');
  }
  const submitAsk = (request: string) => {
    closeAsk();
    onAsk?.(request);
  };
  const [reply, setReply] = useState('');
  const submitReply = (answer: string) => {
    setReply('');
    onReply?.(answer);
  };

  if (!content) return null;
  let form: ReactNode = null;
  if (content.kind === 'idle' && content.mode === 'ask') {
    form = <RequestForm key="ask" label="Nhập yêu cầu" value={draft} onChange={setDraft} onSubmit={submitAsk} />;
  } else if (content.kind === 'result' && onReply) {
    form = <RequestForm key="reply" label="Trả lời" value={reply} onChange={setReply} onSubmit={submitReply} />;
  }
  return (
    <Island
      content={content}
      leaving={live === null}
      icon={icon}
      onStop={onStop}
      onOpenChat={onOpenChat}
      onConfirmDecision={onConfirmDecision}
      onDismiss={content.kind === 'idle' ? closeAsk : dismissOutcome}
      onOpenAsk={openAsk}
      form={form}
    />
  );
}

interface IslandProps extends Pick<ScreenAgentHudProps, 'icon' | 'onStop' | 'onOpenChat' | 'onConfirmDecision'> {
  readonly content: IslandContent;
  readonly leaving: boolean;
  /** Thu lại: kết quả thì bỏ kết quả, lúc rảnh thì về vạch nhỏ. */
  readonly onDismiss: () => void;
  readonly onOpenAsk: () => void;
  /** Ô nhập đang cần ở thân thẻ: yêu cầu mới, hoặc câu trả lời cho Trợ lý. */
  readonly form: ReactNode;
}

function Island({
  content,
  leaving,
  icon,
  onStop,
  onOpenChat,
  onConfirmDecision,
  onDismiss,
  onOpenAsk,
  form,
}: IslandProps) {
  const [hovered, setHovered] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [clipped, setClipped] = useState(false);
  const [size, setSize] = useState<IslandSize | null>(null);
  const islandRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLElement>(null);
  const setHeader = useCallback((element: HTMLElement | null) => {
    headerRef.current = element;
  }, []);
  const labelRef = useRef<HTMLSpanElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  const mode = content.kind === 'idle' ? content.mode : null;
  if (mode && pinned) setPinned(false);
  const run = content.kind === 'run' ? content.state : null;
  const result = content.kind === 'result' ? content.outcome : null;
  const confirm = run?.confirm;
  const message = result ? result.message || resultStatusLabel(result.status) : '';
  const longResult = result !== null && result.status !== 'completed' && message.length > LONG_RESULT_LENGTH;
  const hasForm = form !== null;
  const expanded = !leaving && (hasForm || (mode === null && (Boolean(confirm) || hovered || pinned || longResult)));
  let label = message;
  if (mode) label = GREETING;
  else if (run) label = confirm ? 'Chờ xác nhận' : run.actionLabel;
  else if (result && hasForm) label = 'Cần bạn trả lời';
  else if (result && expanded) label = resultStatusLabel(result.status);

  const resting = mode === 'rest';
  const measure = useCallback(() => {
    const apply = (next: IslandSize) =>
      setSize((current) => (current && current.width === next.width && current.height === next.height ? current : next));
    if (resting) {
      apply(hovered ? REST_HOVER_SIZE : REST_SIZE);
      return;
    }
    const header = headerRef.current;
    const text = labelRef.current;
    if (!header || !text) return;
    const limit = viewportWidth() - EDGE * 2;
    const css = window.getComputedStyle(header);
    let width = (Number.parseFloat(css.paddingLeft) || 0) + (Number.parseFloat(css.paddingRight) || 0);
    const items = Array.from(header.children) as HTMLElement[];
    for (const item of items) width += item.contains(text) ? text.offsetWidth : item.offsetWidth;
    width += LABEL_GAP * Math.max(0, items.length - 1);
    const pill = Math.min(Math.ceil(width) + 1, PILL_MAX_WIDTH, limit);
    const next = expanded
      ? { width: Math.min(CARD_WIDTH, limit), height: PILL_HEIGHT + (bodyRef.current?.offsetHeight ?? 0) }
      : { width: Math.max(pill, PILL_HEIGHT), height: PILL_HEIGHT };
    setClipped(width > next.width);
    apply(next);
  }, [expanded, resting, hovered]);

  useIsomorphicLayoutEffect(measure);
  useEffect(() => {
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [measure]);

  // Bấm "Cho phép bấm" thì nút dưới con trỏ biến mất và trình duyệt không báo rời chuột: tự xét theo vị trí con trỏ.
  useEffect(() => {
    if (!hovered) return;
    const onPointerMove = (event: PointerEvent) => {
      if (event.target instanceof Node && !islandRef.current?.contains(event.target)) setHovered(false);
    };
    window.addEventListener('pointermove', onPointerMove, { capture: true });
    return () => window.removeEventListener('pointermove', onPointerMove, { capture: true });
  }, [hovered]);

  // Lời chào và kết quả tự thu lại; đang rê chuột vào hoặc đang chờ trả lời thì không.
  let autoCloseMs: number | null = null;
  if (mode === 'greet') autoCloseMs = GREET_MS;
  else if (result && !pinned && !hasForm) autoCloseMs = longResult ? RESULT_LONG_MS : RESULT_MS;
  useEffect(() => {
    if (autoCloseMs === null || leaving || hovered) return;
    const timer = setTimeout(onDismiss, autoCloseMs);
    return () => clearTimeout(timer);
  }, [autoCloseMs, leaving, hovered, onDismiss]);

  // Ô nhập đang mở: bấm ra ngoài thì thu lại.
  useEffect(() => {
    if (!hasForm || leaving) return;
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !islandRef.current?.contains(event.target)) onDismiss();
    };
    document.addEventListener('pointerdown', onPointerDown, { capture: true });
    return () => document.removeEventListener('pointerdown', onPointerDown, { capture: true });
  }, [hasForm, leaving, onDismiss]);
  const onKeyDown = (event: ReactKeyboardEvent) => {
    if (!hasForm || event.ctrlKey || event.metaKey) return;
    // Chữ gõ trong ô không được chạm phím tắt của trang; Esc chỉ thu thẻ, không đóng hộp thoại bên dưới.
    event.stopPropagation();
    if (event.key !== 'Escape') return;
    onDismiss();
    headerRef.current?.focus({ preventScroll: true });
  };

  const tone = confirm ? confirm.risk : result ? result.status : (mode ?? 'running');
  const step = run ? Math.max(1, run.step) : 0;
  const progress = run && run.maxSteps > 0 ? Math.min(1, step / run.maxSteps) : 1;
  const top = topAvoiding(confirm?.rect, size);
  const islandStyle: CSSProperties = {
    ...(size ? { width: `${size.width}px`, height: `${size.height}px` } : {}),
    ...(top === undefined ? {} : { top: `${top}px` }),
  };

  const badge = (
    <span className={styles.badge}>
      {mode ? null : (
        <svg viewBox="0 0 36 36" aria-hidden="true" className={styles.ring}>
          <circle cx="18" cy="18" r="16.5" />
          <circle cx="18" cy="18" r="16.5" pathLength={1} style={{ strokeDashoffset: 1 - progress }} />
        </svg>
      )}
      <span className={styles.badgeIcon}>{result && !hasForm ? <ResultIcon status={result.status} /> : icon}</span>
    </span>
  );
  const labelNode = (
    <span className={styles.label} title={label} data-clipped={clipped || undefined}>
      <span key={label} ref={labelRef} className={styles.labelText}>
        {label}
      </span>
    </span>
  );

  return (
    <>
      {confirm && !leaving ? (
        <span
          aria-hidden="true"
          data-page-agent-ignore="true"
          data-browser-use-ignore="true"
          data-screen-agent-hud="true"
          data-risk={confirm.risk}
          className={styles.targetRing}
          style={{
            top: `${confirm.rect.top - 4}px`,
            left: `${confirm.rect.left - 4}px`,
            width: `${confirm.rect.width + 8}px`,
            height: `${confirm.rect.height + 8}px`,
          }}
        />
      ) : null}

      <div
        ref={islandRef}
        id="savina-screen-agent-hud"
        data-page-agent-ignore="true"
        data-browser-use-ignore="true"
        data-screen-agent-hud="true"
        data-tone={tone}
        data-expanded={expanded || undefined}
        className={[styles.island, leaving ? styles.leaving : ''].filter(Boolean).join(' ')}
        style={islandStyle}
        onPointerEnter={(event) => {
          if (event.pointerType !== 'touch') setHovered(true);
        }}
        onPointerLeave={() => setHovered(false)}
        onKeyDown={onKeyDown}
        // Gửi xong con trỏ vẫn nằm trên thẻ: thu lại để lộ trang cho người dùng xem Trợ lý làm.
        onSubmit={() => setHovered(false)}
      >
        {mode ? (
          <button
            ref={setHeader}
            type="button"
            className={styles.header}
            aria-expanded={mode === 'ask'}
            onClick={mode === 'ask' ? onDismiss : onOpenAsk}
          >
            {badge}
            {labelNode}
            <span aria-hidden="true" className={styles.pulse} />
          </button>
        ) : (
          <div
            ref={setHeader}
            className={styles.header}
            role="status"
            aria-live="polite"
            onClick={() => setPinned((value) => !value)}
          >
            {badge}
            {labelNode}
            {run ? (
              <>
                <span aria-hidden="true" className={styles.pulse} />
                <span className={styles.step} aria-label={`Bước ${step}/${run.maxSteps}`}>
                  {step}/{run.maxSteps}
                </span>
                <button
                  type="button"
                  className={styles.stopIcon}
                  aria-label="Dừng"
                  title="Dừng (Esc)"
                  onClick={(event) => {
                    event.stopPropagation();
                    onStop();
                  }}
                >
                  <span aria-hidden="true" />
                </button>
              </>
            ) : null}
          </div>
        )}

        <div className={styles.body} aria-hidden={!expanded} inert={!expanded}>
          <div ref={bodyRef} className={styles.bodyMeasure}>
            {mode ? <div className={styles.bodyInner}>{form}</div> : null}
            {confirm ? <ConfirmBody confirm={confirm} onDecision={onConfirmDecision} /> : null}
            {mode || confirm ? null : (
              <div className={styles.bodyInner}>
                <p className={styles.bodyTitle}>{run ? run.task : message}</p>
                {form}
                {run ? (
                  <div className={styles.steps} aria-hidden="true">
                    {Array.from({ length: run.maxSteps }, (_, index) => (
                      <i
                        key={index}
                        data-state={index + 1 < step ? 'done' : index + 1 === step ? 'current' : undefined}
                      />
                    ))}
                  </div>
                ) : null}
                {hasForm ? null : (
                  <div className={styles.actions}>
                    <button type="button" className={styles.secondaryButton} onClick={onOpenChat}>
                      Mở chat
                    </button>
                    {run ? (
                      <button type="button" className={styles.dangerButton} onClick={onStop}>
                        Dừng (Esc)
                      </button>
                    ) : null}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </>
  );
}
