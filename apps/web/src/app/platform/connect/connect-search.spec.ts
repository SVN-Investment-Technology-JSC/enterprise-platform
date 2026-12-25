import { filterQuickSearch, type QuickSearchEntry } from '../../(tenant)/tenant-quick-search';
import { CONNECT_SEARCH } from './connect-search';

const entries: QuickSearchEntry[] = CONNECT_SEARCH.map((entry) => ({ id: entry.label, group: 'Dữ liệu & Tích hợp', label: entry.label, hint: entry.hint, keywords: entry.keywords, searchOnly: true, onSelect: () => undefined }));

describe('Tìm nhanh Super admin: ERP Connect', () => {
  it('gõ không dấu ra đúng điểm vào; không gõ thì không hiện (searchOnly)', () => {
    expect(filterQuickSearch(entries, '')).toEqual([]);
    expect(filterQuickSearch(entries, 'zalo').map((e) => e.label)).toContain('Cấu hình Zalo OA');
    expect(filterQuickSearch(entries, 'han muc').map((e) => e.label)).toEqual(['Hạn mức Khách hàng (Connect) theo công ty']);
    expect(filterQuickSearch(entries, 'bat tinh nang').map((e) => e.label)).toEqual(['Bật Khách hàng (Connect) cho công ty']);
    expect(filterQuickSearch(entries, 'otp').map((e) => e.label)).toContain('Kênh xác minh và thông số OTP');
    expect(filterQuickSearch(entries, 'thoa thuan').map((e) => e.label)).toEqual(['Thoả thuận ứng dụng của khách']);
    expect(filterQuickSearch(entries, 'ca nhan').map((e) => e.label)).toEqual(['Vùng Cá nhân của khách']);
    expect(filterQuickSearch(entries, 'truy cap').map((e) => e.label)).toEqual(['Nhật ký truy cập của khách']);
  });

  it('mọi điểm vào dẫn tới trang Super admin có thật', () => {
    for (const entry of CONNECT_SEARCH) expect(['/platform/connect', '/platform/tenants']).toContain(entry.href);
  });
});
