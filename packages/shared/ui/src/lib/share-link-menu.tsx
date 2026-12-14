'use client';

import { Link2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { ShareLinkButton, absoluteErpLink, copyTextToClipboard, shareButtonClass } from './share-link-button';
import styles from './share-link.module.css';
import { toast } from './sonner';

export interface ShareLinkOption {
  /** Tên lựa chọn, ví dụ "Link đơn". */
  readonly label: string;
  /** Đường dẫn tương đối (bắt đầu bằng `/`); người nhận phải đăng nhập và có quyền xem. */
  readonly path: string;
}

/**
 * Nút "Chia sẻ" có nhiều link: một link thì là nút sao chép như `ShareLinkButton`; từ hai link trở lên mở menu nhỏ để chọn link nào
 * sao chép (vd đơn từ có hồ sơ quy trình: "Link đơn" và "Link hồ sơ quy trình"). Menu đóng khi bấm ra ngoài hoặc nhấn Esc.
 */
export function ShareLinkMenu({ links, className }: { readonly links: readonly ShareLinkOption[]; readonly className?: string }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return undefined;
    const onPointer = (event: MouseEvent) => {
      if (root.current && !root.current.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (links.length === 0) return null;
  const first = links[0] as ShareLinkOption;
  // Một link: chỉ hiện biểu tượng chia sẻ (bấm là sao chép), không chữ.
  if (links.length === 1) return <ShareLinkButton path={first.path} className={className} label={null} />;

  return (
    <div ref={root} className={styles.menuRoot}>
      <button
        type="button"
        className={shareButtonClass(className, 'Chia sẻ')}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Chia sẻ link"
        title="Sao chép link để gửi người xử lý"
        onClick={() => setOpen((value) => !value)}
      >
        <Link2 size={15} aria-hidden="true" />
        Chia sẻ
      </button>
      {open ? (
        <div role="menu" className={styles.menu}>
          {links.map((link) => (
            <button
              key={link.path}
              type="button"
              role="menuitem"
              className={styles.menuItem}
              onClick={async () => {
                setOpen(false);
                const ok = await copyTextToClipboard(absoluteErpLink(link.path));
                if (ok) toast.success(`Đã sao chép ${link.label.toLowerCase()}. Dán vào tin nhắn để gửi người xử lý.`);
                else toast.error('Không sao chép được link. Hãy chép từ thanh địa chỉ.');
              }}
            >
              {link.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
