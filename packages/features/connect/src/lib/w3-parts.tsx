'use client';

import { ChevronLeft } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';
import { initials } from './ui-parts';
import ui from './ui.module.css';
import w3 from './w3.module.css';
import type { ConnectSide } from './w3-api';

/** Lớp gốc theo phía: khách dùng bảng màu của mẫu, nhân viên giữ màu ERP. */
export const sideClass = (side: ConnectSide): string => (side === 'customer' ? w3.cx : w3.sx);

/** Ảnh chữ viết tắt như mẫu (.av xanh / .av.g xanh lá / .av.o cam), màu cố định theo người. */
export function W3Avatar({ seed, name, big, text }: { seed: string; name: string; big?: boolean; text?: string }) {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  const tone = [w3.av, `${w3.av} ${w3.avG}`, `${w3.av} ${w3.avO}`][hash % 3];
  return <span className={`${tone} ${big ? w3.avBig : ''}`} aria-hidden="true">{text ?? initials(name)}</span>;
}

/** Ô đánh dấu kiểu mẫu (vuông viền xanh, tô xanh khi chọn); vẫn là `<input type="checkbox">` thật cho bàn phím và trình đọc màn hình. */
export function W3Check({ checked, onChange, disabled, children, label }: { checked: boolean; onChange?: (value: boolean) => void; disabled?: boolean; children?: ReactNode; label?: string }) {
  return (
    <label className={w3.chkRow}>
      <input type="checkbox" checked={checked} disabled={disabled || !onChange} aria-label={label} onChange={(e) => onChange?.(e.target.checked)} />
      <span className={w3.chk} aria-hidden="true" />
      {children}
    </label>
  );
}

const openSheets: symbol[] = [];

/**
 * Màn dạng "điện thoại" của mẫu: thanh tiêu đề trắng kiểu ERP "‹ Tiêu đề" + nút bên phải, nội dung cuộn. Trên máy tính là hộp giữa màn hình, điện thoại là toàn màn.
 * Bấm ra ngoài hoặc Esc là đóng (Esc chỉ đóng màn trên cùng).
 */
export function W3Sheet({ side, title, onClose, action, children, label }: { side: ConnectSide; title: ReactNode; onClose: () => void; action?: ReactNode; children: ReactNode; label: string }) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const me = Symbol('sheet');
    openSheets.push(me);
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || openSheets[openSheets.length - 1] !== me) return;
      event.preventDefault();
      event.stopPropagation();
      close.current();
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      const at = openSheets.indexOf(me);
      if (at >= 0) openSheets.splice(at, 1);
    };
  }, []);
  return (
    <div className={`${ui.root} ${ui.overlay}`} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }} style={{ height: 'auto' }}>
      <div role="dialog" aria-modal="true" aria-label={label} className={`${ui.dialog} ${sideClass(side)} ${w3.screen}`} style={{ padding: 0, gap: 0, overflow: 'hidden' }}>
        <div className={w3.top}>
          <button type="button" onClick={onClose} aria-label="Quay lại" style={{ display: 'inline-flex', alignItems: 'center', gap: 2, minWidth: 0, textAlign: 'left' }}>
            <ChevronLeft size={18} aria-hidden="true" />
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{title}</span>
          </button>
          {action ?? null}
        </div>
        <div className={w3.body}>{children}</div>
      </div>
    </div>
  );
}

/** "02/12" theo giờ máy (tự định dạng: ICU của từng trình duyệt cho vi-VN khác nhau, có máy ra "02-12"). */
export const dayMonth = (iso: string | null | undefined): string => {
  if (!iso) return '';
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? '' : `${String(at.getDate()).padStart(2, '0')}/${String(at.getMonth() + 1).padStart(2, '0')}`;
};

/** Lỗi thành chữ cho người dùng. */
export const errorText = (cause: unknown, fallback: string): string => (cause instanceof Error && cause.message ? cause.message : fallback);

/**
 * Làm mới định kỳ (chỉ khi trang đang hiện) cho các mục nhỏ trong cột thông tin (thiết lập nhóm, lưu vết người mời): cột đã tải lại theo tín hiệu realtime của màn cha,
 * nên ở đây không mở thêm đăng ký socket cho từng mục (phía nhân viên còn tránh mở nhầm socket của khách).
 */
export function useW3Refresh(onTick: () => void, everyMs: number): void {
  const callback = useRef(onTick);
  callback.current = onTick;
  useEffect(() => {
    const timer = setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') callback.current();
    }, everyMs);
    return () => clearInterval(timer);
  }, [everyMs]);
}
