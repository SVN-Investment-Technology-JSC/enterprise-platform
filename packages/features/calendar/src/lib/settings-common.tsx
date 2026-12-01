'use client';

import type { CalendarSettings } from '@enterprise-platform/contracts-calendar';
import { Loader2 } from 'lucide-react';
import { useCallback, useState, type ReactNode } from 'react';
import type { CalendarApi } from './calendar-api';
import { useDialogClose } from './dialog';
import { safeColor } from './item-view';
import styles from './settings.module.css';
import ui from './calendar-ui.module.css';

export interface SettingsTabProps {
  readonly api: CalendarApi;
  readonly settings: CalendarSettings;
  /** Tải lại cấu hình sau khi lưu. */
  readonly reload: () => Promise<void>;
}

/** Chạy một thao tác lưu: giữ trạng thái đang chạy và lỗi (tiếng Việt) để hiện trong tab. */
export function useSettingsAction(reload: () => Promise<void>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = useCallback(
    async (work: () => Promise<unknown>): Promise<boolean> => {
      setBusy(true);
      setError('');
      try {
        await work();
        await reload();
        return true;
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'Không lưu được. Vui lòng thử lại.');
        return false;
      } finally {
        setBusy(false);
      }
    },
    [reload],
  );
  return { busy, error, run, clearError: () => setError('') };
}

export function ColorInput({ value, onChange, label }: { readonly value: string; readonly onChange: (next: string) => void; readonly label: string }) {
  return (
    <span className={styles.colorBox}>
      <input type="color" aria-label={label} value={safeColor(value)} onChange={(event) => onChange(event.target.value)} />
      <span className={styles.colorHex}>{safeColor(value)}</span>
    </span>
  );
}

export function Swatch({ color, children }: { readonly color: string; readonly children?: ReactNode }) {
  return (
    <span className={styles.swatch}>
      <span className={ui.dot} style={{ background: safeColor(color) }} aria-hidden />
      {children}
    </span>
  );
}

/** Chân của form sửa một mục cấu hình: Huỷ (qua luồng hỏi lại khi đã nhập dở) và Lưu. */
export function EditorFooter({ busy, canSave, onSave }: { readonly busy: boolean; readonly canSave: boolean; readonly onSave: () => void }) {
  const requestClose = useDialogClose();
  return (
    <>
      <button type="button" className={ui.btnGhost} onClick={requestClose} disabled={busy}>
        Huỷ
      </button>
      <button type="button" className={ui.btnPrimary} onClick={onSave} disabled={busy || !canSave}>
        {busy ? <Loader2 size={16} className={ui.spin} aria-hidden /> : null}
        Lưu
      </button>
    </>
  );
}

export const HEX_COLOR = /^#[0-9a-f]{6}$/i;
