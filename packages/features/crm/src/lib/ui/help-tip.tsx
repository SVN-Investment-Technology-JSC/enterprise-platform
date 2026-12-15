'use client';

import { CircleHelp } from 'lucide-react';
import styles from './kit.module.scss';

/**
 * Dấu ? nhỏ: lời giải thích chỉ hiện khi rê chuột (tooltip trình duyệt), thay cho đoạn mô tả thường trực.
 * Ẩn khỏi cây trợ năng để không đổi tên truy cập của ô nhập hay tiêu đề chứa nó.
 */
export function HelpTip({ text }: { readonly text: string }) {
  return (
    <span className={styles.helpTip} title={text} aria-hidden>
      <CircleHelp size={14} />
    </span>
  );
}
