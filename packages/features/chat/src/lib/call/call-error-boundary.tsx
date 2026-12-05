'use client';

import { Component, type ReactNode } from 'react';
import styles from './call.module.scss';

interface Props {
  readonly children: ReactNode;
  /** Rời cuộc gọi khi giao diện không dựng lại được. */
  readonly onLeave: () => void;
}

interface State {
  readonly error: Error | null;
  readonly attempt: number;
}

/**
 * Giao diện cuộc gọi gặp lỗi lúc vẽ thì chỉ phần cuộc gọi hiện lời báo (kèm lý do) và hai nút "Thử lại" / "Rời cuộc gọi", KHÔNG kéo sập cả khung chat
 * (trước đây một lỗi ở đây làm cả trang chat chuyển sang "Chat gặp lỗi" và cuộc gọi mất theo).
 */
export class CallErrorBoundary extends Component<Props, State> {
  override state: State = { error: null, attempt: 0 };

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  override componentDidCatch(error: unknown): void {
    console.error('Giao diện cuộc gọi gặp lỗi:', error);
  }

  override render(): ReactNode {
    const { error, attempt } = this.state;
    if (!error) return <div key={attempt} style={{ display: 'contents' }}>{this.props.children}</div>;
    return (
      <div className={styles.backdrop} role="alertdialog" aria-label="Giao diện cuộc gọi gặp lỗi">
        <div className={styles.endedCard}>
          <strong>Giao diện cuộc gọi gặp lỗi</strong>
          <small style={{ color: '#64748b', wordBreak: 'break-word' }}>{error.message || 'Không rõ nguyên nhân'}</small>
          <div className={styles.rowEnd}>
            <button type="button" className={styles.btn} onClick={() => this.setState({ error: null, attempt: attempt + 1 })} title="Dựng lại giao diện cuộc gọi, không ngắt cuộc gọi">
              Thử lại
            </button>
            <button type="button" className={`${styles.btn} ${styles.btnDanger}`} onClick={this.props.onLeave} title="Rời cuộc gọi">
              Rời cuộc gọi
            </button>
          </div>
        </div>
      </div>
    );
  }
}
