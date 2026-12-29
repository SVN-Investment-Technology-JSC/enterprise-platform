/** Mặc định khi chưa đặt `CONNECT_ERP_ORIGIN`: tên miền ERP chính thức (cùng mặc định của link họp `MEETING_PUBLIC_BASE_URL`). */
export const DEFAULT_ERP_ORIGIN = 'https://erp.svndts.com';

/**
 * Trang đăng nhập CHUNG của SVN ERP cho nút "Đăng nhập" ở cổng khách (khác host: cổng khách là `CONNECT_PORTAL_HOST`). Lấy từ biến môi trường
 * `CONNECT_ERP_ORIGIN` của web (vd. `https://erp.svndts.com`); chỉ nhận http(s) và chỉ lấy phần origin; sai hoặc vắng thì dùng mặc định.
 * Khách gõ số điện thoại + mật khẩu ở đó như nhân viên; xong ERP chuyển về `/dang-nhap#<mã>` của cổng khách.
 */
export function connectErpLoginUrl(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env['CONNECT_ERP_ORIGIN']?.trim();
  let origin = DEFAULT_ERP_ORIGIN;
  if (raw) {
    try {
      const url = new URL(raw);
      if (url.protocol === 'https:' || url.protocol === 'http:') origin = url.origin;
    } catch {
      // Giá trị sai: giữ mặc định.
    }
  }
  return `${origin}/login`;
}

/** Địa chỉ ERP (chỉ phần origin) cho nút "Vào bằng tài khoản ERP" ở trang mời của cổng khách: cùng nguồn với `connectErpLoginUrl`. */
export function connectErpOrigin(env: NodeJS.ProcessEnv = process.env): string {
  return connectErpLoginUrl(env).replace(/\/login$/, '');
}
