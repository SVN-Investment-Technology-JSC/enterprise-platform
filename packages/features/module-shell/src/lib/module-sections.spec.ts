import { MODULE_SECTIONS, moduleSectionAllowed, moduleSectionsOf, moduleSectionUrl } from './module-sections';

describe('Mục con của phân hệ cho ô tìm nhanh', () => {
  it('khai cho mọi phân hệ có menu riêng; khoá khớp key trong danh mục phân hệ', () => {
    expect(Object.keys(MODULE_SECTIONS).sort()).toEqual(
      ['connect', 'correspondence', 'crm', 'finance', 'hrm', 'inventory', 'maintenance', 'procedure-engine', 'shared', 'social', 'workspace'].sort(),
    );
    expect(moduleSectionsOf('không-có')).toEqual([]);
  });

  it('mỗi mục có nhãn, đường mở hợp lệ (#hash hoặc /đường-dẫn) và không trùng trong cùng phân hệ', () => {
    for (const [key, sections] of Object.entries(MODULE_SECTIONS)) {
      const seen = new Set<string>();
      for (const section of sections) {
        expect(section.label.trim()).not.toBe('');
        expect(section.path).toMatch(/^(#[a-z-]+(\/[a-z-]+)?|\/[a-z0-9\-/?=]*)$/);
        expect(seen.has(section.path)).toBe(false);
        seen.add(section.path);
      }
      expect(sections.length).toBeGreaterThan(0);
      void key;
    }
  });

  it('Khách hàng (Connect): tám điểm vào có quyền đúng, mở /customers kèm ?view=, tìm không dấu ra đúng mục', () => {
    const sections = moduleSectionsOf('connect');
    expect(sections.map((s) => s.label)).toEqual(['Khách của tôi', 'Khách chờ nhận', 'Mời khách', 'Cài đặt Khách hàng', 'Mẫu trả lời nhanh', 'Tin nhắn đã lưu', 'Thông báo khuyến mãi', 'Liên kết từ chat']);
    expect(sections.map((s) => moduleSectionUrl('/customers', s))).toEqual([
      '/customers', '/customers/?view=waiting', '/customers/?view=invite', '/customers/?view=settings', '/customers/?view=quick-replies', '/customers/?view=saved', '/customers/?view=promotions', '/customers/?view=links',
    ]);
    // Quyền: người chỉ xem khách của mình không thấy Chờ nhận/Mời khách/Cài đặt; quản trị tenant thấy hết.
    const visible = (held: string[], admin = false) => sections.filter((s) => moduleSectionAllowed(s, held, admin)).map((s) => s.label);
    expect(visible(['connect.inbox.view'])).toEqual(['Khách của tôi', 'Mẫu trả lời nhanh', 'Tin nhắn đã lưu']);
    expect(visible(['connect.inbox.view', 'connect.inbox.shared'])).toEqual(['Khách của tôi', 'Khách chờ nhận', 'Mẫu trả lời nhanh', 'Tin nhắn đã lưu']);
    expect(visible(['connect.inbox.view', 'connect.invite.manage'])).toEqual(['Khách của tôi', 'Mời khách', 'Mẫu trả lời nhanh', 'Tin nhắn đã lưu']);
    expect(visible(['connect.invite.manage'])).toEqual(['Mời khách', 'Mẫu trả lời nhanh', 'Tin nhắn đã lưu']);
    expect(visible(['connect.inbox.view', 'connect.promotion.send'])).toEqual(['Khách của tôi', 'Mẫu trả lời nhanh', 'Tin nhắn đã lưu', 'Thông báo khuyến mãi']);
    // Hub "Liên kết từ chat" (W5): cần quyền Biến thành nghiệp vụ.
    expect(visible(['connect.inbox.view', 'connect.work.create'])).toEqual(['Khách của tôi', 'Mẫu trả lời nhanh', 'Tin nhắn đã lưu', 'Liên kết từ chat']);
    expect(visible([], true)).toHaveLength(8);
    expect(visible([])).toEqual([]);
  });

  it('nối đường mở vào launchUrl: hash, đường dẫn, trang chủ', () => {
    expect(moduleSectionUrl('/modules/workspace', { path: '#projects' })).toBe('/modules/workspace#projects');
    expect(moduleSectionUrl('/modules/hrm', { path: '/employees?view=decisions' })).toBe('/modules/hrm/employees?view=decisions');
    expect(moduleSectionUrl('/modules/finance', { path: '/' })).toBe('/modules/finance');
  });

  it('quyền: không đòi quyền thì ai cũng thấy; đòi thì cần bất kỳ quyền nào; quản trị tenant luôn thấy', () => {
    expect(moduleSectionAllowed({}, [])).toBe(true);
    expect(moduleSectionAllowed({ anyOf: [] }, [])).toBe(true);
    const section = { anyOf: ['hrm.report.view', 'hrm.manage'] };
    expect(moduleSectionAllowed(section, ['hrm.self.read'])).toBe(false);
    expect(moduleSectionAllowed(section, ['hrm.self.read', 'hrm.manage'])).toBe(true);
    expect(moduleSectionAllowed(section, [], true)).toBe(true);
  });

  it('có các mục người dùng hay tìm, kể cả mục sâu: "đơn từ" ở HRM, "phiếu lương", "báo giá"', () => {
    const labels = (key: string) => moduleSectionsOf(key).map((section) => section.label);
    expect(labels('hrm')).toEqual(expect.arrayContaining(['Đơn từ cần xử lý', 'Đơn từ của tôi', 'Tổng hợp đơn từ', 'Phiếu lương', 'Giám sát chấm công']));
    expect(labels('crm')).toContain('Báo giá');
    expect(labels('workspace')).toEqual(expect.arrayContaining(['Dự án', 'Tài liệu']));
  });

  it('Mạng nội bộ có mục Danh bạ, tìm được bằng "số điện thoại" và mở đúng trang /directory', () => {
    const entry = moduleSectionsOf('social').find((section) => section.label === 'Danh bạ');
    expect(entry?.path).toBe('/directory');
    expect(entry?.hint).toContain('số điện thoại');
  });

  it('Hồ sơ & Tài liệu có Google Drive của tôi, Thêm lối tắt Drive và Kết nối Google Drive, mở đúng vị trí trong menu Tài liệu', () => {
    const shared = moduleSectionsOf('shared');
    expect(shared.map((section) => section.label)).toEqual(
      expect.arrayContaining(['Tài liệu công ty', 'Google Drive của tôi', 'Thêm lối tắt Drive', 'Kết nối Google Drive']),
    );
    const byLabel = (label: string) => shared.find((section) => section.label === label);
    expect(moduleSectionUrl('/modules/shared', byLabel('Google Drive của tôi') as never)).toBe('/modules/shared#google-drive');
    expect(moduleSectionUrl('/modules/shared', byLabel('Thêm lối tắt Drive') as never)).toBe('/modules/shared#google-drive/add');
    expect(moduleSectionUrl('/modules/shared', byLabel('Kết nối Google Drive') as never)).toBe('/modules/shared#google-drive/connect');
    expect(byLabel('Google Drive của tôi')?.hint).toContain('Tài liệu');
  });
});
