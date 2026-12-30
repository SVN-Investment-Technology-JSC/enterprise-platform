import styles from './chat.module.scss';

/** Giải thích của ô "Rời nhóm trong im lặng" (dùng làm chú thích "?" và trong test). */
export const LEAVE_SILENT_HINT = 'Chỉ trưởng nhóm và phó nhóm biết bạn rời nhóm. Thành viên khác không thấy thông báo nào.';

/**
 * Ô tích "Rời nhóm trong im lặng" (như Zalo) đặt trong hộp xác nhận "Rời nhóm?". Trạng thái do bên gọi giữ để gửi kèm
 * `chatApi.leave(id, { silent })`.
 */
export function LeaveSilentOption({ checked, onChange }: { readonly checked: boolean; readonly onChange: (checked: boolean) => void }) {
  return (
    <label className={styles.leaveSilent}>
      <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} />
      <span>Rời nhóm trong im lặng</span>
      <span className={styles.leaveSilentHint} title={LEAVE_SILENT_HINT} aria-label={LEAVE_SILENT_HINT} role="img">
        ?
      </span>
    </label>
  );
}
