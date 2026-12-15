import type { ReactNode } from 'react';

/**
 * Hình mặc định (nét, cùng bộ với lucide) của ứng dụng lõi khi superadmin chưa gán icon thương hiệu cho ô icon của
 * ứng dụng đó (`module.calendar`, `module.report`, `module.mail` ở Thương hiệu → Vị trí icon). Khoá lạ thì trả `undefined` để nơi dùng
 * quay về mã ngắn như mọi phân hệ.
 */
export function coreAppGlyph(key: string, size = 20): ReactNode {
  const shapes = key === 'calendar' ? CALENDAR : key === 'report' ? REPORT : key === 'mail' ? MAIL : undefined;
  if (!shapes) return undefined;
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {shapes}
    </svg>
  );
}

const CALENDAR = (
  <>
    <rect x="3" y="4" width="18" height="18" rx="2" />
    <path d="M16 2v4M8 2v4M3 10h18" />
  </>
);

const MAIL = (
  <>
    <rect x="3" y="5" width="18" height="14" rx="2" />
    <path d="m3 7 9 6 9-6" />
  </>
);

const REPORT = (
  <>
    <path d="M3 3v16a2 2 0 0 0 2 2h16" />
    <path d="M18 17V9M13 17V5M8 17v-3" />
  </>
);
