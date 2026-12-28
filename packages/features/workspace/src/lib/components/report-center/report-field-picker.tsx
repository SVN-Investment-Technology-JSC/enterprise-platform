'use client';

import type { ReportSection } from '@enterprise-platform/contracts-workspace';
import { useState } from 'react';
import { isSectionShown, toggleField, toggleSection } from '../../report-hidden-fields';
import { Dialog } from '../dialog';
import styles from './report-center.module.scss';

/** Hộp chọn phần và trường của báo cáo. Áp dụng cho cả bản xem trước, bản in và mọi định dạng xuất. */
export function ReportFieldPicker({
  sections,
  hidden,
  onApply,
  onClose,
}: {
  readonly sections: readonly ReportSection[];
  readonly hidden: ReadonlySet<string>;
  readonly onApply: (hidden: ReadonlySet<string>) => void;
  readonly onClose: () => void;
}) {
  const [draft, setDraft] = useState<ReadonlySet<string>>(hidden);
  const setAll = (shown: boolean) => setDraft((current) => sections.reduce<ReadonlySet<string>>((next, section) => toggleSection(section, next, shown), current));
  return (
    <Dialog
      open
      size="wide"
      title="Chọn nội dung báo cáo"
      submitLabel="Áp dụng"
      submitDisabled={!sections.some((section) => isSectionShown(section, draft))}
      guardDiscard={false}
      onClose={onClose}
      onSubmit={() => onApply(draft)}
    >
      <div className={styles.pickActions}>
        <button type="button" className={styles.pickLink} onClick={() => setAll(true)}>
          Chọn tất cả
        </button>
        <button type="button" className={styles.pickLink} onClick={() => setAll(false)}>
          Bỏ chọn tất cả
        </button>
      </div>
      {sections.map((section) => {
        const shown = isSectionShown(section, draft);
        const partial = shown && section.fields.some((field) => draft.has(field.id));
        return (
          <fieldset key={section.id} className={styles.pickSection} aria-label={section.label}>
            <label className={styles.pickHead}>
              <input
                type="checkbox"
                checked={shown}
                ref={(input) => {
                  if (input) input.indeterminate = partial;
                }}
                onChange={() => setDraft(toggleSection(section, draft, !shown || partial))}
              />
              <span>{section.label}</span>
            </label>
            {section.fields.length > 0 ? (
              <div className={styles.pickFields}>
                {section.fields.map((field) => (
                  <label key={field.id}>
                    <input
                      type="checkbox"
                      checked={shown && !draft.has(field.id)}
                      onChange={(event) => setDraft(toggleField(section, field.id, draft, event.target.checked))}
                    />
                    <span>{field.label}</span>
                  </label>
                ))}
              </div>
            ) : null}
          </fieldset>
        );
      })}
    </Dialog>
  );
}
