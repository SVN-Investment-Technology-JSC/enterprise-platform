import type { LucideIcon } from 'lucide-react';
import { forwardRef, type SVGProps } from 'react';

interface GoogleDriveIconProps extends Omit<SVGProps<SVGSVGElement>, 'ref'> {
  readonly size?: number | string;
  readonly strokeWidth?: number | string;
  readonly absoluteStrokeWidth?: boolean;
}

/**
 * Biểu tượng Google Drive (tam giác ba cạnh) dạng nét đơn sắc, cùng kiểu và cùng bộ prop với icon `lucide-react`
 * (`size`, `strokeWidth`, `className`) để đặt vào chỗ nào đang nhận `LucideIcon` (menu, tìm nhanh, danh sách).
 * Đơn sắc theo `currentColor` nên theo màu chữ, sáng và tối đều đọc được; superadmin vẫn đổi được qua ô icon (Thư viện icon).
 */
export const GoogleDriveIcon = forwardRef<SVGSVGElement, GoogleDriveIconProps>(function GoogleDriveIcon(
  { size = 24, strokeWidth = 2, absoluteStrokeWidth: _absolute, ...rest },
  ref,
) {
  return (
    <svg
      ref={ref}
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden={rest['aria-label'] ? undefined : true}
      {...rest}
    >
      {/* Hình thoi nghiêng của logo Drive: cạnh trên, hai cạnh bên và đáy. */}
      <path d="M8.2 3h7.6l6 10.4-3.8 6.6H6l-3.8-6.6z" />
      <path d="M8.2 3 14 13.4h7.8" />
      <path d="M15.8 3 10 13.4 6 20" />
      <path d="M2.2 13.4H14" />
    </svg>
  );
}) as unknown as LucideIcon;
