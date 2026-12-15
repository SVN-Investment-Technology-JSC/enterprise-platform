'use client';

import { Link2 } from 'lucide-react';
import type { ReactNode } from 'react';
import styles from './share-link.module.css';
import { toast } from './sonner';

/** Link tuyệt đối tới một đường dẫn của ERP (cùng tên miền với trang đang mở); đường dẫn phải bắt đầu bằng `/`. */
export function absoluteErpLink(path: string, origin = typeof window === 'undefined' ? '' : window.location.origin): string {
  return `${origin}${path.startsWith('/') ? path : `/${path}`}`;
}

/** Chép chữ vào bộ nhớ tạm: dùng Clipboard API, không có hoặc bị chặn thì dùng ô nhập ẩn. `true` nếu chép được. */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // rơi xuống cách dự phòng
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

export interface ShareLinkButtonProps {
  /** Đường dẫn tương đối của phiếu (`/modules/hrm/approvals?request=<mã>`): người nhận bấm vào là mở đúng phiếu đó. */
  readonly path: string;
  readonly className?: string;
  readonly label?: ReactNode;
  readonly title?: string;
}

/**
 * Class của nút: bố cục (biểu tượng cách chữ, không xuống dòng) luôn áp dụng; phần màu sắc lấy của nơi dùng nếu có,
 * không thì dùng kiểu nút viền trắng mặc định. Không chữ thì nút vuông.
 */
export function shareButtonClass(className: string | undefined, label: ReactNode): string {
  const look = className ?? styles.button;
  const iconOnly = label === null || label === undefined || label === false || label === '';
  return [styles.layout, look, iconOnly && !className ? styles.iconOnly : ''].filter(Boolean).join(' ');
}

/**
 * Nút "Chia sẻ" ở góc chi tiết đơn từ, hồ sơ quy trình, dự án: sao chép link trỏ đúng phiếu để gửi người có thẩm quyền xử lý.
 * Người nhận phải đăng nhập và có quyền xem phiếu như bình thường; link không cấp thêm quyền nào.
 */
export function ShareLinkButton({ path, className, label = 'Chia sẻ', title = 'Sao chép link phiếu này để gửi người xử lý' }: ShareLinkButtonProps) {
  return (
    <button
      type="button"
      className={shareButtonClass(className, label)}
      title={title}
      aria-label="Sao chép link chia sẻ"
      onClick={async () => {
        const ok = await copyTextToClipboard(absoluteErpLink(path));
        if (ok) toast.success('Đã sao chép link. Dán vào tin nhắn để gửi người xử lý.');
        else toast.error('Không sao chép được link. Hãy chép từ thanh địa chỉ.');
      }}
    >
      <Link2 size={15} aria-hidden="true" />
      {label}
    </button>
  );
}
