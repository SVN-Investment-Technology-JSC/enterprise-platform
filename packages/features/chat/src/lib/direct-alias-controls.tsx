'use client';

import { Pencil } from 'lucide-react';
import { useState } from 'react';
import { AliasDialog } from './alias-dialog';
import styles from './chat.module.scss';
import { saveAlias, useContactAlias } from './contact-aliases';

/**
 * Phần "Tên gợi nhớ" trong thông tin hội thoại 1-1: dòng tên thật khi đã đặt tên gợi nhớ và nút "Đổi tên gợi nhớ".
 * Tên gợi nhớ chỉ mình thấy; tên thật và tên trong nhóm không đổi.
 */
export function DirectAliasControls({ peerUserId, realName }: { peerUserId: string; realName: string }) {
  const alias = useContactAlias(peerUserId);
  const [open, setOpen] = useState(false);
  return (
    <>
      {alias ? (
        <span className={styles.infoSubtitle} title={`Tên thật: ${realName}`}>
          Tên thật: {realName}
        </span>
      ) : null}
      <div className={styles.infoHeroActions}>
        <button type="button" className={styles.infoChip} onClick={() => setOpen(true)}>
          <Pencil aria-hidden="true" /> {alias ? 'Đổi tên gợi nhớ' : 'Đặt tên gợi nhớ'}
        </button>
      </div>
      {open ? (
        <AliasDialog
          realName={realName}
          initial={alias ?? ''}
          description="Chỉ mình bạn thấy tên này, trong danh sách trò chuyện 1-1. Tên thật và tên trong nhóm không thay đổi."
          onSave={(next) => saveAlias(peerUserId, next)}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}
