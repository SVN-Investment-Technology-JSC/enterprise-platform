/** Điểm vào của ERP Connect ở Super admin (chỉ hiện khi gõ tìm). Hạn mức và bật tính năng theo công ty nằm ở trang của từng công ty. */
export const CONNECT_SEARCH: ReadonlyArray<{ label: string; hint: string; keywords: string; href: string }> = [
  { label: 'Cấu hình Zalo OA', hint: 'ERP Connect', keywords: 'zalo oa app id secret token mau zns khach hang connect', href: '/platform/connect' },
  { label: 'Kênh xác minh và thông số OTP', hint: 'ERP Connect', keywords: 'otp xac minh so dien thoai khach vang lai connect', href: '/platform/connect' },
  { label: 'Thoả thuận ứng dụng của khách', hint: 'ERP Connect', keywords: 'thoa thuan dieu khoan chinh sach ung dung tai khoan khach dang ky bvdlcn quyen rieng tu connect terms', href: '/platform/connect' },
  { label: 'Nhật ký truy cập của khách', hint: 'ERP Connect', keywords: 'nhat ky truy cap dang nhap dang xuat ip thiet bi luu 24 thang nd 147 an ninh mang xuat csv connect access log', href: '/platform/connect' },
  { label: 'Vùng Cá nhân của khách', hint: 'ERP Connect', keywords: 'ca nhan ban be nhat ky nhom ca nhan tep chi luu dien thoai han giu tep connect personal', href: '/platform/connect' },
  { label: 'Hạn mức Khách hàng (Connect) theo công ty', hint: 'Công ty > Hạn mức', keywords: 'han muc so khach dung luong tep otp connect', href: '/platform/tenants' },
  { label: 'Bật Khách hàng (Connect) cho công ty', hint: 'Công ty > Tính năng', keywords: 'bat tinh nang feature connect khach hang chat', href: '/platform/tenants' },
];

