'use client';

import { Sparkles } from 'lucide-react';
import styles from '../shared.module.scss';

const LABEL = 'Trợ lý được đọc';

/** Dấu nhỏ cạnh tên thư mục quản trị kho cho Trợ lý đọc; tên hiện khi rê chuột. */
export function AssistantFlag() {
  return (
    <span className={styles.assistantFlag} role="img" aria-label={LABEL} title={LABEL}>
      <Sparkles size={12} aria-hidden />
    </span>
  );
}
