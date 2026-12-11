import { NextResponse } from 'next/server';

/**
 * Mã bản dựng của web đang chạy trên máy chủ. Công khai (không cần đăng nhập, không lộ gì ngoài mã) và không bao giờ được cache:
 * trang chat mở lâu so mã này với mã nhúng trong JS của nó để biết đã có bản mới (docs/desktop-assistant.md).
 * `NEXT_PUBLIC_BUILD_ID` được thay thẳng vào mã lúc build, cùng giá trị với JS trình duyệt (xem `next.config.js`).
 */
export const dynamic = 'force-dynamic';

export function GET() {
  return NextResponse.json(
    { id: process.env.NEXT_PUBLIC_BUILD_ID ?? '' },
    { headers: { 'Cache-Control': 'no-store, max-age=0' } },
  );
}
