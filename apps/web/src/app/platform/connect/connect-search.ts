/** Điểm vào của SVN Connect ở Super admin (chỉ hiện khi gõ tìm). Hạn mức và bật tính năng theo công ty nằm ở trang của từng công ty. */
export const CONNECT_SEARCH: ReadonlyArray<{ label: string; hint: string; keywords: string; href: string }> = [
  { label: 'Cấu hình Zalo OA', hint: 'SVN Connect', keywords: 'zalo oa app id secret token mau zns khach hang connect', href: '/platform/connect' },
  { label: 'Kênh xác minh và thông số OTP', hint: 'SVN Connect', keywords: 'otp xac minh so dien thoai khach vang lai connect', href: '/platform/connect' },
  { label: 'Hạn mức Khách hàng (Connect) theo công ty', hint: 'Công ty > Hạn mức', keywords: 'han muc so khach dung luong tep otp connect', href: '/platform/tenants' },
  { label: 'Bật Khách hàng (Connect) cho công ty', hint: 'Công ty > Tính năng', keywords: 'bat tinh nang feature connect khach hang chat', href: '/platform/tenants' },
];

