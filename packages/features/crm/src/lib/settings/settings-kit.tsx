'use client';

import { CheckCircle2, CircleDot, RotateCcw } from 'lucide-react';
import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { CrmDialog } from '../components/crm-ui';
import styles from '../sales.module.scss';
import { Card, PageHeader, useLeaveGuard } from '../ui';
import local from './settings.module.scss';
import { settingsTabInfo, type CrmSettingsTab } from './settings.model';

// --- Chặn rời mục khi còn thay đổi chưa lưu ------------------------------------------

interface SettingsGuardValue {
  /** Form `id` đang có (true) hoặc không còn (false) thay đổi chưa lưu. */
  readonly mark: (id: string, dirty: boolean) => void;
  /** Chạy `action` ngay nếu không còn gì chưa lưu; ngược lại hỏi lại trước khi chạy. */
  readonly guard: (action: () => void) => void;
}

const SettingsGuardContext = createContext<SettingsGuardValue>({
  mark: () => undefined,
  guard: (action) => action(),
});

/**
 * Bọc trang Cấu hình: form nào đang sửa dở thì đăng ký vào đây; chuyển mục (menu trái, tab con) khi còn thay đổi
 * chưa lưu thì hỏi "Rời mục này?" thay vì lặng lẽ bỏ dữ liệu. Tải lại, đóng tab thì trình duyệt tự hỏi (`useLeaveGuard`).
 */
export function SettingsGuardProvider({ children }: { children: ReactNode }) {
  const dirtyIds = useRef(new Set<string>());
  const [pending, setPending] = useState<(() => void) | null>(null);
  const mark = useCallback((id: string, dirty: boolean) => {
    if (dirty) dirtyIds.current.add(id);
    else dirtyIds.current.delete(id);
  }, []);
  const guard = useCallback((action: () => void) => {
    if (dirtyIds.current.size === 0) action();
    else setPending(() => action);
  }, []);
  const value = useMemo(() => ({ mark, guard }), [mark, guard]);
  return (
    <SettingsGuardContext.Provider value={value}>
      {children}
      {pending ? (
        <CrmDialog
          open
          title="Rời mục này?"
          subtitle="Một số thay đổi chưa được lưu."
          submitLabel="Rời và bỏ thay đổi"
          cancelLabel="Ở lại"
          danger
          onClose={() => setPending(null)}
          onSubmit={() => {
            const action = pending;
            dirtyIds.current.clear();
            setPending(null);
            action();
          }}
        >
          <p className={styles.muted}>Thông tin vừa sửa ở mục này sẽ mất nếu rời đi. Bấm "Ở lại" để quay về lưu.</p>
        </CrmDialog>
      ) : null}
    </SettingsGuardContext.Provider>
  );
}

/** Đăng ký trạng thái "đang sửa dở" của một form cấu hình với trang (và cảnh báo của trình duyệt khi rời trang). */
export function useSettingsDirty(dirty: boolean): void {
  const id = useId();
  const { mark } = useContext(SettingsGuardContext);
  useLeaveGuard(dirty);
  useEffect(() => {
    mark(id, dirty);
    return () => mark(id, false);
  }, [id, dirty, mark]);
}

export function useSettingsGuard(): (action: () => void) => void {
  return useContext(SettingsGuardContext).guard;
}

// --- Đầu mục và thẻ form -----------------------------------------------------------------

/** Đầu trang của một mục cấu hình: tên mục và câu mô tả lấy từ mục lục, nút chính bên phải. */
export function SettingsHeader({ tab, count, actions, description }: { tab: CrmSettingsTab; count?: number; actions?: ReactNode; description?: ReactNode }) {
  const info = settingsTabInfo(tab);
  return <PageHeader title={info.label} count={count} description={description ?? info.description} actions={actions} />;
}

/**
 * Thẻ chứa một form cấu hình nhỏ (lưu tại chỗ, không mở hộp thoại): chân thẻ báo "Có thay đổi chưa lưu", nút Hoàn tác và
 * nút Lưu chỉ bật khi đã sửa. Chuyển mục khi đang sửa dở thì trang hỏi lại.
 */
export function SettingsFormCard({
  title,
  subtitle,
  icon,
  extra,
  dirty,
  saving,
  submitLabel = 'Lưu thay đổi',
  submitDisabled,
  error,
  onSubmit,
  onReset,
  'aria-label': ariaLabel,
  children,
}: {
  title: string;
  subtitle?: ReactNode;
  icon?: ReactNode;
  extra?: ReactNode;
  dirty: boolean;
  saving?: boolean;
  submitLabel?: string;
  submitDisabled?: boolean;
  error?: string;
  onSubmit: () => void;
  onReset?: () => void;
  'aria-label'?: string;
  children: ReactNode;
}) {
  useSettingsDirty(dirty && !saving);
  return (
    <Card title={title} subtitle={subtitle} icon={icon} extra={extra} aria-label={ariaLabel ?? title}>
      <form
        noValidate
        className={local.formCard}
        onSubmit={(event) => {
          event.preventDefault();
          if (!saving && !submitDisabled) onSubmit();
        }}
      >
        {children}
        {error ? (
          <p role="alert" className={local.formCardError}>
            {error}
          </p>
        ) : null}
        <div className={local.saveBar}>
          <span className={dirty ? local.saveBarDirty : local.saveBarClean}>
            {dirty ? <CircleDot size={14} aria-hidden /> : <CheckCircle2 size={14} aria-hidden />}
            {dirty ? 'Có thay đổi chưa lưu' : 'Đã lưu'}
          </span>
          {onReset ? (
            <button type="button" className={styles.buttonGhost} disabled={!dirty || saving} onClick={onReset}>
              <RotateCcw size={14} aria-hidden /> Hoàn tác
            </button>
          ) : null}
          <button type="submit" className={styles.buttonPrimary} disabled={saving || submitDisabled || !dirty}>
            {saving ? 'Đang lưu…' : submitLabel}
          </button>
        </div>
      </form>
    </Card>
  );
}

// --- Công tắc bật, tắt trong dòng ----------------------------------------------------------

/**
 * Công tắc bật, tắt ngay trong dòng bảng (loại tài liệu, mẫu báo giá, tổ chức...): bấm là lưu, chữ bên cạnh nói trạng
 * thái hiện tại. `label` là tên đọc màn hình (ví dụ "Dùng mẫu Báo giá thiết bị").
 */
export function ActiveSwitch({
  checked,
  label,
  onChange,
  disabled,
  busy,
  onText = 'Đang dùng',
  offText = 'Đã tắt',
}: {
  checked: boolean;
  label: string;
  onChange?: (next: boolean) => void;
  disabled?: boolean;
  busy?: boolean;
  onText?: string;
  offText?: string;
}) {
  return (
    <span className={local.switchWrap}>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        title={label}
        aria-busy={busy || undefined}
        disabled={disabled || busy || !onChange}
        className={checked ? local.switchOn : local.switchOff}
        onClick={(event) => {
          event.stopPropagation();
          onChange?.(!checked);
        }}
      >
        <span className={local.switchThumb} aria-hidden />
      </button>
      <span className={checked ? local.switchTextOn : local.switchTextOff}>{checked ? onText : offText}</span>
    </span>
  );
}

/** Công tắc kèm nhãn dài, dùng trong form (thay ô tích cho lựa chọn bật, tắt một tính năng). */
export function SwitchField({
  checked,
  label,
  hint,
  onChange,
  disabled,
}: {
  checked: boolean;
  label: string;
  hint?: ReactNode;
  onChange: (next: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <div className={local.switchField}>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        disabled={disabled}
        className={checked ? local.switchOn : local.switchOff}
        onClick={() => onChange(!checked)}
      >
        <span className={local.switchThumb} aria-hidden />
      </button>
      <span className={local.switchFieldText}>
        <span className={local.switchFieldLabel}>{label}</span>
        {hint ? <span className={local.switchFieldHint}>{hint}</span> : null}
      </span>
    </div>
  );
}
