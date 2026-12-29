'use client';

import { HelpCircle, X } from 'lucide-react';
import QRCode from 'qrcode';
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import ui from './ui.module.css';

/** Nhãn "?" gọn: giải thích nằm trong tooltip, không chiếm chỗ trên màn hình. */
export function Hint({ text }: { text: string }) {
  return (
    <span role="img" aria-label={text} title={text} className={ui.hint}>
      <HelpCircle size={14} />
    </span>
  );
}

/**
 * Chữ viết tắt (tối đa 2 chữ cái) giống chat nội bộ (`initialsOf`): chữ đầu của từ đầu và từ cuối, "Trần Minh Nam" → "TN", để cùng một người có cùng chữ ở danh sách,
 * đầu khung chat, bong bóng và cột thông tin. Bỏ danh xưng ở đầu ("Anh Trần Hùng" → "TH") và dấu câu/ký hiệu ("Nhóm kho (Minh Phát)" → "NP").
 */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).map((w) => w.replace(/^[^\p{L}\p{N}]+/u, '')).filter(Boolean);
  const titled = words.length > 2 && /^(anh|chị|chi|em|cô|chú|bác|ông|bà|a|c)$/i.test(words[0]) ? words.slice(1) : words;
  if (titled.length === 1) return titled[0].slice(0, 2).toUpperCase();
  const picked = titled.length > 1 ? [titled[0], titled[titled.length - 1]] : [];
  return picked.map((w) => w[0] ?? '').join('').toUpperCase() || '?';
}

/**
 * Chữ trên logo doanh nghiệp: tên viết hoa ở cuối (vd. "Công ty CP Năng lượng SAVINA" → "SA"), không thì chữ đầu của HAI từ cuối ("Công ty CP Nhà máy Thép
 * Phương Nam" → "PN"): tên công ty thường mở đầu bằng "Công ty…", lấy từ đầu thì logo nào cũng là "C".
 */
export function brandInitials(name: string): string {
  const words = name.trim().split(/\s+/).map((w) => w.replace(/^[^\p{L}\p{N}]+/u, '')).filter(Boolean);
  const last = words[words.length - 1] ?? '';
  if (/^[A-ZĐ]{2,}$/u.test(last)) return last.slice(0, 2);
  return words.length > 1 ? words.slice(-2).map((w) => w[0]).join('').toUpperCase() : initials(name);
}

/**
 * Màu nền cố định theo từng người (cùng người luôn cùng màu): nền nhạt chữ đậm, CÙNG công thức với ảnh chữ của chat nội bộ (`pastelAvatarStyle` của feature-chat)
 * để cùng một người có cùng màu ở danh sách, đầu khung, bong bóng. Viết lại tại chỗ (không nhập từ feature-chat) để các bản giả feature-chat trong kiểm thử không phải có hàm này.
 */
export function tone(seed: string): CSSProperties {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  const hue = hash % 360;
  return { background: `hsl(${hue} 75% 90%)`, color: `hsl(${hue} 45% 32%)` };
}

/** Ảnh đại diện: ảnh nếu có (lỗi thì về chữ viết tắt), không thì chữ viết tắt trên nền màu theo người. */
export function Avatar({ seed, name, src, size = 40, className, text }: { seed: string; name: string; src?: string | null; size?: number; className?: string; /** Chữ hiện thay chữ viết tắt (vd. logo doanh nghiệp). */ text?: string }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  const cls = [ui.av, size === 34 ? ui.av34 : size === 56 ? ui.av56 : '', className ?? ''].filter(Boolean).join(' ');
  const box: CSSProperties = size === 34 || size === 40 || size === 56 ? {} : { width: size, height: size, fontSize: Math.round(size * 0.36) };
  return (
    <span className={cls} style={{ ...box, ...(src && !failed ? {} : tone(seed || name)) }} aria-hidden="true">
      {src && !failed ? <img src={src} alt="" onError={() => setFailed(true)} /> : (text ?? initials(name))}
    </span>
  );
}

/** Các hộp thoại đang mở, mới nhất cuối: Esc chỉ đóng hộp trên cùng (vd. "Chọn nhân viên" mở từ "Tạo nhóm" thì Esc không đóng luôn hộp Tạo nhóm). */
const openDialogs: symbol[] = [];

/** Hộp thoại: bấm ra ngoài hoặc Esc là đóng; màn hẹp thành ngăn trượt từ dưới. */
export function Dialog({ label, onClose, wide, size, children, head }: { label: string; onClose: () => void; wide?: boolean; /** `xl`: hộp rộng cho bảng (nhật ký). */ size?: 'xl'; children: ReactNode; head?: ReactNode }) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const me = Symbol('dialog');
    openDialogs.push(me);
    // Bắt Esc trước (capture) và chặn lan: hộp thoại nằm trong khung chat nổi thì Esc chỉ đóng hộp thoại, không đóng cả khung chat.
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || openDialogs[openDialogs.length - 1] !== me) return;
      event.preventDefault();
      event.stopPropagation();
      close.current();
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      const at = openDialogs.indexOf(me);
      if (at >= 0) openDialogs.splice(at, 1);
    };
  }, []);
  return (
    <div className={`${ui.root} ${ui.overlay}`} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }} style={{ height: 'auto' }}>
      <div role="dialog" aria-modal="true" aria-label={label} className={`${ui.dialog} ${wide ? ui.dialogWide : ''} ${size === 'xl' ? ui.dialogXl : ''}`}>
        <div className={ui.dialogHead}>
          {head ?? <h2>{label}</h2>}
          <button type="button" className={`${ui.icon} ${ui.iconMuted}`} aria-label="Đóng" onClick={onClose}><X size={18} /></button>
        </div>
        {children}
      </div>
    </div>
  );
}

/** QR (ảnh PNG dữ liệu) của một đường dẫn. */
export function useQr(value: string | undefined, width = 360): string | undefined {
  const [qr, setQr] = useState<string>();
  useEffect(() => {
    if (!value) return setQr(undefined);
    let live = true;
    void QRCode.toDataURL(value, { margin: 1, width, errorCorrectionLevel: 'M' }).then((url) => live && setQr(url)).catch(() => undefined);
    return () => {
      live = false;
    };
  }, [value, width]);
  return qr;
}

/** Số điện thoại che giữa: 0903 ••• 218. */
export function maskPhone(phone: string): string {
  const local = phone.replace(/^\+?84/, '0').replace(/\D/g, '');
  if (local.length < 7) return phone;
  return `${local.slice(0, 4)} ••• ${local.slice(-3)}`;
}

/** Số điện thoại dạng nội địa (0xxxxxxxxx) cho liên kết Zalo. */
export function localPhone(phone: string): string {
  return phone.replace(/^\+?84/, '0').replace(/\D/g, '');
}

/** Giờ ngắn kiểu danh sách chat: hôm nay "09:42", hôm qua "Hôm qua", trong tuần "T2", cũ hơn "12/11". */
export function shortTime(iso: string | null | undefined, now = new Date()): string {
  if (!iso) return '';
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diff = Math.round((day(now) - day(at)) / 86_400_000);
  if (diff <= 0) return at.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
  if (diff === 1) return 'Hôm qua';
  if (diff < 7) return at.getDay() === 0 ? 'CN' : `T${at.getDay() + 1}`;
  return at.toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit' });
}

/** Sao chép chữ; trả true nếu được. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
