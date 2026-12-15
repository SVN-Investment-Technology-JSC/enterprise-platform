'use client';

import { CalendarRange } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { DatePickerInput } from '@enterprise-platform/shared-ui/date-picker';
import {
  CREATED_RANGE_PRESETS,
  NO_CREATED_RANGE,
  createdRangeLabel,
  isCreatedRangeActive,
  type CreatedRange,
} from '../project-created-range';
import styles from '../workspace.module.scss';
import { useKeepInViewport } from './use-keep-in-viewport';

/**
 * Nút "Ngày tạo" trên thanh công cụ trang Dự án: bấm một khoảng chọn sẵn là lọc ngay; hoặc nhập từ ngày / đến ngày.
 * Lịch chọn ngày nổi ra ngoài bảng (`.ant-picker-dropdown`), nên bấm vào lịch không tính là bấm ra ngoài.
 */
export function ProjectCreatedRangeButton({
  value,
  onChange,
}: {
  readonly value: CreatedRange;
  readonly onChange: (range: CreatedRange) => void;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useKeepInViewport(box, open);
  const active = isCreatedRangeActive(value);

  useEffect(() => {
    if (!open) return undefined;
    const close = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (box.current?.contains(target) || target?.closest?.('.ant-picker-dropdown')) return;
      setOpen(false);
    };
    document.addEventListener('mousedown', close, true);
    return () => document.removeEventListener('mousedown', close, true);
  }, [open]);

  const custom = value.preset === 'custom' ? value : { preset: 'custom' as const };
  return (
    <div ref={box} className={styles.timelinePanelBox}>
      <button
        type="button"
        className={active || open ? styles.timelineToggleOn : styles.timelineToggle}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        <CalendarRange size={13} aria-hidden />
        {createdRangeLabel(value)}
      </button>
      {open ? (
        <div
          className={`${styles.timelinePanel} ${styles.timelinePanelLeft} ${styles.createdRangePanel}`}
          role="dialog"
          aria-label="Lọc theo ngày tạo dự án"
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.stopPropagation();
              setOpen(false);
            }
          }}
        >
          <div className={styles.createdRangePresets} role="group" aria-label="Khoảng chọn sẵn">
            {CREATED_RANGE_PRESETS.map((preset) => (
              <button
                key={preset.key}
                type="button"
                aria-pressed={value.preset === preset.key}
                className={value.preset === preset.key ? styles.createdRangePresetOn : styles.createdRangePreset}
                onClick={() => {
                  onChange({ preset: preset.key });
                  setOpen(false);
                }}
              >
                {preset.label}
              </button>
            ))}
          </div>
          <div className={styles.createdRangeCustom}>
            <label className={styles.filterField}>
              <span className={styles.filterLabel}>Từ ngày</span>
              <DatePickerInput
                height={34}
                aria-label="Ngày tạo từ ngày"
                value={custom.from ?? ''}
                onChange={(from) => onChange({ ...custom, from: from || undefined })}
              />
            </label>
            <label className={styles.filterField}>
              <span className={styles.filterLabel}>Đến ngày</span>
              <DatePickerInput
                height={34}
                aria-label="Ngày tạo đến ngày"
                value={custom.to ?? ''}
                onChange={(to) => onChange({ ...custom, to: to || undefined })}
              />
            </label>
          </div>
          <div className={styles.reqPanelFoot}>
            <span className={styles.muted}>Mặc định dự án tạo mới nhất nằm trên cùng.</span>
            {active ? (
              <button
                type="button"
                className={styles.linkButton}
                onClick={() => {
                  onChange(NO_CREATED_RANGE);
                  setOpen(false);
                }}
              >
                Bỏ lọc ngày tạo
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
