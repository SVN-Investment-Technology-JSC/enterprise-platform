'use client';

import { CircleHelp } from 'lucide-react';
import styles from './project-allocation-table.module.scss';

/** Dấu ? nhỏ: lời giải thích hiện khi rê chuột/chạm (tooltip), thay cho đoạn mô tả thường trực. */
export function HelpTip({ text }: { readonly text: string }) {
  return (
    <span className={styles.helpTip} title={text} aria-label={text} role="img">
      <CircleHelp size={14} aria-hidden="true" />
    </span>
  );
}
