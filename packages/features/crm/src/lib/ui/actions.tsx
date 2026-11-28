'use client';

import { Popconfirm } from '@enterprise-platform/shared-ui';
import { Dropdown, type MenuProps } from 'antd';
import { MoreHorizontal } from 'lucide-react';
import type { ReactNode } from 'react';
import styles from './kit.module.scss';

/**
 * Nút biểu tượng trong dòng bảng hoặc đầu thẻ (Sửa, Xoá, Tải về...). Luôn có `label` để đọc màn hình và hiện gợi ý
 * khi rê chuột. `confirm` bọc Popconfirm cho thao tác xoá, huỷ.
 */
export function IconAction({
  label,
  icon,
  onClick,
  danger,
  disabled,
  confirm,
}: {
  label: string;
  icon: ReactNode;
  onClick?: () => void;
  danger?: boolean;
  disabled?: boolean;
  confirm?: { title: string; description?: string; okText?: string; onConfirm: () => void | Promise<void> };
}) {
  const button = (
    <button
      type="button"
      className={danger ? `${styles.iconAction} ${styles.iconActionDanger}` : styles.iconAction}
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={confirm ? undefined : onClick}
    >
      {icon}
    </button>
  );
  if (!confirm || disabled) return button;
  return (
    <Popconfirm
      title={confirm.title}
      description={confirm.description}
      okText={confirm.okText ?? label}
      cancelText="Huỷ"
      okType={danger ? 'danger' : 'primary'}
      placement="bottom-end"
      onConfirm={confirm.onConfirm}
    >
      {button}
    </Popconfirm>
  );
}

export interface MenuAction {
  readonly key: string;
  readonly label: string;
  readonly icon?: ReactNode;
  readonly danger?: boolean;
  readonly disabled?: boolean;
  readonly onClick: () => void;
  /** Đường kẻ phân cách trước mục này. */
  readonly divider?: boolean;
}

/**
 * Menu "Thêm thao tác" (nút ba chấm) cho các thao tác ít dùng, để dòng bảng và đầu trang chi tiết không chật nút.
 * Thao tác nguy hiểm trong menu phải tự hỏi lại (mở hộp xác nhận) vì Popconfirm không bám được vào mục menu.
 */
export function ActionMenu({ actions, label = 'Thêm thao tác', button }: { actions: readonly MenuAction[]; label?: string; button?: ReactNode }) {
  const visible = actions.filter(Boolean);
  if (!visible.length) return null;
  const items: MenuProps['items'] = visible.flatMap((action) => [
    ...(action.divider ? [{ type: 'divider' as const, key: `${action.key}-divider` }] : []),
    { key: action.key, label: action.label, icon: action.icon, danger: action.danger, disabled: action.disabled },
  ]);
  return (
    <Dropdown
      trigger={['click']}
      placement="bottomRight"
      menu={{
        items,
        onClick: ({ key, domEvent }) => {
          domEvent.stopPropagation();
          visible.find((action) => action.key === key)?.onClick();
        },
      }}
    >
      {button ?? (
        <button type="button" className={styles.iconAction} aria-label={label} title={label} onClick={(event) => event.stopPropagation()}>
          <MoreHorizontal size={16} />
        </button>
      )}
    </Dropdown>
  );
}
