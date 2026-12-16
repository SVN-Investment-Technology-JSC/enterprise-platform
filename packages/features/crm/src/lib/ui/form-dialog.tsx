'use client';

import { useAssistantEmbed } from '@enterprise-platform/feature-module-shell';
import { Popconfirm } from '@enterprise-platform/shared-ui';
import { AlertCircle, X } from 'lucide-react';
import {
  cloneElement,
  useCallback,
  useId,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import styles from './kit.module.scss';
import { HelpTip } from './help-tip';
import { useLayer } from './layers';
import buttons from '../sales.module.scss';

function cx(...names: (string | false | null | undefined)[]): string {
  return names.filter(Boolean).join(' ');
}

export interface FormFrameProps {
  readonly title: string;
  readonly subtitle?: ReactNode;
  readonly submitLabel?: string;
  /** Nhãn khi đang gửi (mặc định "Đang lưu…"). */
  readonly submittingLabel?: string;
  readonly cancelLabel?: string;
  readonly submitting?: boolean;
  readonly submitDisabled?: boolean;
  readonly danger?: boolean;
  /** Form đã khác giá trị ban đầu: đóng phải xác nhận, Esc không đóng, rời trang có cảnh báo của trình duyệt. */
  readonly dirty?: boolean;
  /** Hộp chỉ xem (không có ô nhập): đóng được bằng nền, Esc; không có nút gửi. */
  readonly readOnly?: boolean;
  readonly error?: string;
  /** Nội dung chèn ngay trên chân form (cảnh báo cần xác nhận...). */
  readonly notice?: ReactNode;
  /** Chữ hoặc nút ở bên trái chân form (ví dụ "Các trường có * là bắt buộc", nút Xoá). */
  readonly footerStart?: ReactNode;
  /** Nút phụ chèn trước nút chính (ví dụ "Lưu nháp"). */
  readonly extraActions?: ReactNode;
  readonly onClose: () => void;
  readonly onSubmit?: () => void;
  readonly children: ReactNode;
}

/**
 * Khi `dirty`, trình duyệt hiện hộp cảnh báo của riêng nó lúc tải lại, đóng tab hay rời trang (ui-design 4.4 mục 5).
 * Cùng hành vi `useBeforeUnloadGuard` của shared-ui, viết lại ở đây để bộ UI của CRM chỉ cần Popconfirm từ shared-ui.
 */
export function useLeaveGuard(dirty: boolean): void {
  useEffect(() => {
    if (!dirty) return undefined;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
}

/**
 * Bọc nút Huỷ / X của form: chưa sửa gì thì đóng ngay; đã sửa thì hỏi "Đóng và bỏ thay đổi?" ngay tại nút; đang gửi
 * thì khoá nút.
 */
export function CloseConfirm({
  dirty,
  busy,
  onClose,
  children,
}: {
  dirty: boolean;
  busy?: boolean;
  onClose: () => void;
  children: ReactElement<{ onClick?: unknown; disabled?: boolean }>;
}) {
  if (busy) return cloneElement(children, { disabled: true });
  if (!dirty) return cloneElement(children, { onClick: onClose });
  return (
    <Popconfirm
      title="Đóng và bỏ thay đổi?"
      description="Thông tin vừa nhập chưa được lưu và sẽ bị mất."
      okText="Đóng và bỏ"
      cancelText="Tiếp tục nhập"
      okType="warning"
      placement="top-end"
      onConfirm={onClose}
    >
      {children}
    </Popconfirm>
  );
}

/** Khoá cuộn trang phía sau khi hộp đang mở. */
function useScrollLock(locked: boolean) {
  useEffect(() => {
    if (!locked) return undefined;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previous;
    };
  }, [locked]);
}

/**
 * Trong card Trợ lý (`useAssistantEmbed`) form nằm ngay tại chỗ, rộng hết card: không lớp phủ, không đóng bằng Esc hay X,
 * nút Huỷ đóng ngay, không hiện chữ phụ.
 */
function FormFrame({
  variant,
  size,
  title,
  subtitle,
  submitLabel = 'Lưu',
  submittingLabel = 'Đang lưu…',
  cancelLabel = 'Huỷ',
  submitting = false,
  submitDisabled = false,
  danger = false,
  dirty: changed = false,
  readOnly = false,
  error,
  notice,
  footerStart,
  extraActions,
  onClose,
  onSubmit,
  children,
}: FormFrameProps & {
  variant: 'dialog' | 'drawer';
  size: 'md' | 'lg' | 'xl';
}) {
  const embedded = useAssistantEmbed();
  const dirty = changed && !embedded;
  const [mounted, setMounted] = useState(false);
  const [shaking, setShaking] = useState(false);
  // Đã nhập dở mà bấm ra ngoài hoặc Esc: chân form hỏi "Đóng và bỏ?"; bấm ra ngoài lần nữa là đóng luôn.
  const [askLeave, setAskLeave] = useState(false);
  const keepRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  useEffect(() => setMounted(true), []);
  useScrollLock(!embedded);
  const isTopLayer = useLayer();
  useLeaveGuard(dirty && !submitting && !readOnly);

  const nudge = useCallback(() => {
    setShaking(true);
    window.setTimeout(() => setShaking(false), 340);
  }, []);

  // Bấm ra ngoài hoặc Esc: chưa nhập gì (hoặc hộp chỉ xem) thì đóng ngay cho nhanh; đã nhập dở thì hỏi một lần ở
  // chân form, lần thứ hai thì đóng (không mất dữ liệu vì bấm nhầm, cũng không bắt tìm nút Huỷ).
  const requestClose = useCallback(() => {
    if (submitting || embedded) return;
    if (readOnly || !dirty || askLeave) {
      onClose();
      return;
    }
    setAskLeave(true);
    nudge();
  }, [submitting, embedded, readOnly, dirty, askLeave, onClose, nudge]);

  useEffect(() => {
    if (askLeave) keepRef.current?.focus();
  }, [askLeave]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || !isTopLayer())
        return;
      requestClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [requestClose, isTopLayer]);

  // Mở hộp thì con trỏ vào ô nhập đầu tiên (trong card thì để yên ô chat người dùng đang gõ).
  useEffect(() => {
    if (!mounted || embedded) return;
    const first = panelRef.current?.querySelector<HTMLElement>(
      'input:not([type=hidden]):not([type=file]):not([type=checkbox]):not([type=radio]):not([disabled]):not([readonly]), textarea:not([disabled]):not([readonly])',
    );
    (first ?? panelRef.current)?.focus({ preventScroll: true });
  }, [mounted, embedded]);

  if (!mounted) return null;

  const panelClass =
    variant === 'drawer'
      ? cx(
          styles.drawer,
          size !== 'md' && styles.drawerWide,
          shaking && styles.shake,
        )
      : cx(
          styles.dialog,
          size === 'lg' && styles.dialogWide,
          size === 'xl' && styles.dialogExtraWide,
          shaking && styles.shake,
        );

  const closeButton = (
    <button type="button" className={styles.formClose} aria-label="Đóng">
      <X size={18} />
    </button>
  );

  const frame = (
    <div
      className={cx(
        embedded ? styles.embedded : styles.overlay,
        variant === 'drawer' && !embedded && styles.overlayDrawer,
      )}
      role="presentation"
      onMouseDown={(event) => {
        if (event.target !== event.currentTarget) return;
        requestClose();
      }}
    >
      <div
        ref={panelRef}
        className={panelClass}
        role={embedded ? 'region' : 'dialog'}
        aria-modal={embedded ? undefined : true}
        aria-label={title}
        tabIndex={-1}
      >
        <header className={styles.formHead}>
          <div className={styles.formHeadText}>
            <h2 className={styles.formTitle}>{title}</h2>
            {subtitle && !embedded ? (
              <p className={styles.formSubtitle}>{subtitle}</p>
            ) : null}
          </div>
          {readOnly ? (
            <button
              type="button"
              className={styles.formClose}
              aria-label="Đóng"
              onClick={onClose}
            >
              <X size={18} />
            </button>
          ) : (
            <CloseConfirm dirty={dirty} busy={submitting} onClose={onClose}>
              {closeButton}
            </CloseConfirm>
          )}
        </header>
        <form
          noValidate
          style={{
            display: 'flex',
            flexDirection: 'column',
            flex: 1,
            minHeight: 0,
          }}
          onSubmit={(event) => {
            event.preventDefault();
            // Sự kiện gửi của hộp con (portal) cũng lan lên đây qua cây React: chỉ xử lý form của chính khung này.
            if (event.target !== event.currentTarget) return;
            if (!submitting && !submitDisabled && !readOnly) onSubmit?.();
          }}
          onKeyDown={(event) => {
            // Ctrl/Cmd + Enter gửi form từ bất kỳ ô nào (kể cả ô nhiều dòng), trừ ô nằm trong hộp con.
            if (!event.currentTarget.contains(event.target as Node)) return;
            if (
              event.key === 'Enter' &&
              (event.ctrlKey || event.metaKey) &&
              !submitting &&
              !submitDisabled &&
              !readOnly
            ) {
              event.preventDefault();
              onSubmit?.();
            }
          }}
        >
          <div className={styles.formBody}>
            {children}
            {notice}
            {error ? (
              <p role="alert" className={styles.formError}>
                <AlertCircle size={16} style={{ flex: 'none', marginTop: 1 }} />
                <span>{error}</span>
              </p>
            ) : null}
          </div>
          <footer className={styles.formFoot}>
            {askLeave && dirty && !readOnly ? (
              <>
                <div className={styles.formFootStart} role="alert">
                  <strong>Đóng và bỏ thay đổi?</strong> Thông tin vừa nhập chưa
                  được lưu.
                </div>
                <button
                  ref={keepRef}
                  type="button"
                  className={buttons.buttonGhost}
                  onClick={() => setAskLeave(false)}
                >
                  Tiếp tục nhập
                </button>
                <button
                  type="button"
                  className={buttons.buttonDanger}
                  onClick={onClose}
                >
                  Đóng và bỏ
                </button>
              </>
            ) : (
              <>
                {footerStart && !embedded ? (
                  <div className={styles.formFootStart}>{footerStart}</div>
                ) : null}
                {readOnly ? (
                  <button
                    type="button"
                    className={buttons.buttonGhost}
                    onClick={onClose}
                  >
                    {cancelLabel === 'Huỷ' ? 'Đóng' : cancelLabel}
                  </button>
                ) : (
                  <>
                    <CloseConfirm
                      dirty={dirty}
                      busy={submitting}
                      onClose={onClose}
                    >
                      <button type="button" className={buttons.buttonGhost}>
                        {cancelLabel}
                      </button>
                    </CloseConfirm>
                    {extraActions}
                    {onSubmit ? (
                      <button
                        type="submit"
                        className={
                          danger ? buttons.buttonDanger : buttons.buttonPrimary
                        }
                        disabled={submitting || submitDisabled}
                      >
                        {submitting ? submittingLabel : submitLabel}
                      </button>
                    ) : null}
                  </>
                )}
              </>
            )}
          </footer>
        </form>
      </div>
    </div>
  );
  return embedded ? frame : createPortal(frame, document.body);
}

/** Hộp thoại form ở giữa màn hình: form ngắn, tập trung (đổi trạng thái kèm lý do, thêm một người liên hệ). */
export function FormDialog({
  size = 'md',
  ...props
}: FormFrameProps & { size?: 'md' | 'lg' | 'xl' }) {
  return <FormFrame variant="dialog" size={size} {...props} />;
}

/**
 * Ngăn kéo form trượt từ phải: form nhiều trường (khách hàng, hợp đồng, phiếu) để người dùng vẫn thấy bảng phía
 * sau (ui-design 4.4 mục 8).
 */
export function FormDrawer({
  size = 'md',
  ...props
}: FormFrameProps & { size?: 'md' | 'lg' }) {
  return <FormFrame variant="drawer" size={size} {...props} />;
}

/**
 * Khung nhãn cho nhóm điều khiển không phải ô nhập (nhóm chip, nhóm ô tích): dùng `div role="group"` thay cho
 * `<label>` để bấm vào chữ nhãn không chọn nhầm nút đầu tiên.
 */
export function FieldGroup({
  label,
  required,
  help,
  hint,
  error,
  wide,
  children,
}: {
  label: string;
  required?: boolean;
  /** Giải thích hiện trong tooltip dấu ? cạnh nhãn. */
  help?: string;
  hint?: string;
  error?: string;
  wide?: boolean;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <div
      role="group"
      aria-labelledby={id}
      className={wide ? `${buttons.field} ${buttons.fieldWide}` : buttons.field}
    >
      <span id={id} className={buttons.fieldLabel}>
        {label}
        {required ? <span className={buttons.required}> *</span> : null}
        {help ? <HelpTip text={help} /> : null}
      </span>
      {children}
      {error ? (
        <span className={buttons.fieldError}>{error}</span>
      ) : hint ? (
        <span className={buttons.fieldHint}>{hint}</span>
      ) : null}
    </div>
  );
}

/** Một phần của form có tiêu đề và lưới ô nhập (`columns` cột, mặc định 2). `help` hiện trong tooltip dấu ? cạnh tiêu đề. */
export function FormSection({
  title,
  help,
  extra,
  columns = 2,
  children,
}: {
  title?: string;
  help?: string;
  extra?: ReactNode;
  columns?: 1 | 2 | 3 | 4;
  children: ReactNode;
}) {
    return (
    <section className={styles.formSection} aria-label={title}>
      {title || extra ? (
        <div className={styles.formSectionHead}>
          <div>
            {title ? (
              <h3 className={styles.formSectionTitle}>
                {title}
                {help ? <HelpTip text={help} /> : null}
              </h3>
            ) : null}
          </div>
          {extra}
        </div>
      ) : null}
      <div
        className={styles.formGrid}
        style={{ '--form-cols': columns } as CSSProperties}
      >
        {children}
      </div>
    </section>
  );
}

/** So sánh nông theo JSON (đủ cho giá trị form: chuỗi, số, mảng, đối tượng thường). */
function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Trạng thái form có tính `dirty` so với giá trị ban đầu (không coi "có giá trị" là dirty khi sửa bản ghi cũ).
 * `set('name', value)` đổi một trường; `reset(next)` đặt lại giá trị ban đầu (sau khi lưu).
 */
export function useFormState<T extends object>(initial: T) {
  const [base, setBase] = useState(initial);
  const [values, setValues] = useState(initial);
  const set = useCallback(
    <K extends keyof T>(key: K, value: T[K]) =>
      setValues((current) => ({ ...current, [key]: value })),
    [],
  );
  const patch = useCallback(
    (next: Partial<T>) => setValues((current) => ({ ...current, ...next })),
    [],
  );
  const reset = useCallback((next?: T) => {
    setBase((current) => next ?? current);
    setValues((current) => next ?? current);
  }, []);
  const dirty = useMemo(() => !same(values, base), [values, base]);
  return { values, set, patch, setValues, reset, dirty, initial: base };
}
