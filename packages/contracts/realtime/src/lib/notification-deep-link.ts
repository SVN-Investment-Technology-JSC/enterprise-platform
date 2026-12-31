export function notificationDeepLink(value: string | undefined): string | undefined {
  if (!value?.startsWith('/') || value.startsWith('//') || /\\|%5c/i.test(value)) return undefined;
  const base = 'https://notification.invalid';
  let url: URL;
  try { url = new URL(value, base); } catch { return undefined; }
  if (url.origin !== base) return undefined;
  const path = url.pathname;
  // Trang nhận lời mời ERP Connect bằng tài khoản ERP (`/connect/nhan-loi-moi#<mã-dn>/<moi|chung|nhom>/<mã>`): giữ nguyên phần `#`. Phải đứng trước luật
  // `/connect/<id>` bên dưới (luật đó sẽ đọc nhầm `nhan-loi-moi` là mã hội thoại).
  if (path === '/connect/nhan-loi-moi') return url.search ? undefined : `${path}${url.hash}`;
  const routes: readonly [RegExp, (id: string) => string][] = [
    [/^\/procedures\/instances\/([^/]+)$/, (id) => `/modules/procedure#workspace/${id}`],
    [/^\/workspace\/work-items\/([^/]+)$/, (id) => `/modules/workspace#my-work/work-item/${id}`],
    [/^\/workspace\/calendar\/([^/]+)$/, (id) => `/modules/workspace#my-work/calendar/${id}`],
    [/^\/workspace\/projects\/([^/]+)$/, (id) => `/modules/workspace?project=${id}#projects`],
    [/^\/workspace\/documents\/([^/]+)$/, (id) => `/modules/workspace#documents/${id}`],
    [/^\/workspace\/chat\/([^/]+)$/, (id) => `/modules/workspace#my-work/mention/${encodeURIComponent(url.searchParams.get('message') ?? id)}`],
    [/^\/hrm\/requests\/([^/]+)$/, (id) => `/modules/hrm/requests?request=${id}`],
    // Phiếu lương là tab của trang Hồ sơ; `/modules/hrm/payslips?selected=` (thông báo cũ) vẫn chuyển hướng giữ `selected`.
    [/^\/hrm\/payslips\/([^/]+)$/, (id) => `/modules/hrm/profile?view=payslips&selected=${id}`],
    [/^\/maintenance\/occurrences\/([^/]+)$/, (id) => `/modules/maintenance#history/${id}`],
    [/^\/inventory\/materials\/([^/]+)$/, (id) => `/modules/inventory#stock/${id}`],
    // Chat nội bộ của core: mở bảng điều khiển (luôn có, không phụ thuộc phân hệ) kèm khung chat đúng cuộc trò chuyện.
    [/^\/chat\/([^/]+)$/, (id) => `/dashboard#chat/${id}`],
    // Phòng họp bằng link (mời họp trực tuyến): trang vào họp `/meet/<mã>` của core; trợ lý và mobile cũng hiểu link này.
    [/^\/meet\/([^/]+)$/, (code) => `/meet/${code}`],
    // ERP Connect (hộp thư khách của core): mở đúng hội thoại trong trang Khách hàng.
    [/^\/connect\/([^/]+)$/, (id) => `/customers?conversation=${id}`],
  ];
  for (const [pattern, route] of routes) {
    const match = path.match(pattern);
    if (match) {
      try { return route(encodeURIComponent(decodeURIComponent(match[1]))); }
      catch { return undefined; }
    }
  }
  if (path === '/account/security') return '/login';
  if (path === '/settings/modules') return '/applications';
  // Bảng điều khiển của core (kèm `#chat/<id>` để mở khung chat): luôn có, không phụ thuộc phân hệ.
  if (path === '/dashboard') return `${path}${url.search}${url.hash}`;
  // Lịch biểu của core: `?event=<id>&at=<lần lặp>` (lịch), `?dispatch=<id>&at=<giờ>` (lịch điều xe), `?fleetRequest=<id>` (đăng ký xe).
  if (path === '/calendar') return `${path}${url.search}${url.hash}`;
  // Mail của core: `?account=<hộp thư>&uid=<thư>` mở đúng thư trong hộp thư đó.
  if (path === '/mail') return `${path}${url.search}${url.hash}`;
  // Khách hàng (ERP Connect) của core: `?conversation=<hội thoại>` mở đúng hội thoại.
  if (path === '/customers') return `${path}${url.search}${url.hash}`;
  if (['/workspace', '/inventory', '/maintenance'].includes(path)) return `/modules${path}${url.search}${url.hash}`;
  if (/^\/modules\/(procedure|workspace|hrm|finance|inventory|maintenance|social|crm|correspondence|shared)(\/|$)/.test(path) ||
      ['/applications', '/reports', '/login'].includes(path)) return `${path}${url.search}${url.hash}`;
  return undefined;
}
