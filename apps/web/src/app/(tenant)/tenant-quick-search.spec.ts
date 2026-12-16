import { filterQuickSearch, type QuickSearchEntry } from './tenant-quick-search';

const entry = (id: string, group: string, label: string, over: Partial<QuickSearchEntry> = {}): QuickSearchEntry => ({
  id,
  group,
  label,
  onSelect: () => undefined,
  ...over,
});

const ENTRIES: QuickSearchEntry[] = [
  entry('page:users', 'Trang', 'Tài khoản người dùng', { hint: 'Quản trị danh tính' }),
  entry('module:hrm', 'Ứng dụng', 'Nhân sự & Công'),
  entry('module:crm', 'Ứng dụng', 'Kinh doanh'),
  entry('s:hrm:1', 'Nhân sự & Công', 'Đơn từ cần xử lý', { hint: 'Tổng quan', keywords: 'Nhân sự & Công', searchOnly: true }),
  entry('s:hrm:2', 'Nhân sự & Công', 'Bảng công', { hint: 'Đơn từ của tôi', keywords: 'Nhân sự & Công', searchOnly: true }),
  entry('s:hrm:3', 'Nhân sự & Công', 'Đơn từ của tôi', { hint: 'Cá nhân', keywords: 'Nhân sự & Công', searchOnly: true }),
  entry('s:crm:1', 'Kinh doanh', 'Báo giá', { hint: 'Bán hàng', keywords: 'Kinh doanh', searchOnly: true }),
];

describe('Ô tìm nhanh: lọc và xếp mục', () => {
  it('chưa gõ gì: chỉ trang và ứng dụng, không đổ cả trăm mục con ra', () => {
    expect(filterQuickSearch(ENTRIES, '').map((item) => item.id)).toEqual(['page:users', 'module:hrm', 'module:crm']);
    expect(filterQuickSearch(ENTRIES, '   ').length).toBe(3);
  });

  it('gõ "đơn từ" (không dấu cũng được) ra mục con trong phân hệ, mục khớp nhãn đứng trước mục chỉ khớp chữ phụ', () => {
    for (const term of ['đơn từ', 'don tu', 'DON TU']) {
      expect(filterQuickSearch(ENTRIES, term).map((item) => item.id)).toEqual(['s:hrm:1', 's:hrm:3', 's:hrm:2']);
    }
  });

  it('khớp theo tên phân hệ (chữ phụ) và theo nhóm/trang cha (hint)', () => {
    expect(filterQuickSearch(ENTRIES, 'kinh doanh').map((item) => item.id)).toEqual(['module:crm', 's:crm:1']);
    expect(filterQuickSearch(ENTRIES, 'bán hàng').map((item) => item.id)).toEqual(['s:crm:1']);
  });

  it('giữ nhóm liền nhau theo thứ tự xuất hiện đầu tiên (tiêu đề nhóm không bị tách đôi)', () => {
    const groups = filterQuickSearch(ENTRIES, 'nhân sự').map((item) => item.group);
    expect(groups).toEqual(['Ứng dụng', 'Nhân sự & Công', 'Nhân sự & Công', 'Nhân sự & Công']);
  });

  it('không khớp thì rỗng', () => {
    expect(filterQuickSearch(ENTRIES, 'xyz không có')).toEqual([]);
  });
});

describe('Ô tìm nhanh: Google Drive cá nhân', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { moduleSectionsOf } = require('@enterprise-platform/feature-module-shell') as typeof import('@enterprise-platform/feature-module-shell');
  const entries: QuickSearchEntry[] = [
    entry('module:shared', 'Ứng dụng', 'Hồ sơ & Tài liệu'),
    ...moduleSectionsOf('shared').map((section) =>
      entry(`section:shared:${section.path}`, 'Hồ sơ & Tài liệu', section.label, { hint: section.hint, keywords: 'Hồ sơ & Tài liệu', searchOnly: true }),
    ),
  ];

  it('"Google Drive của tôi", "Thêm lối tắt Drive", "Kết nối Google Drive" tìm được, kể cả gõ không dấu', () => {
    const labels = (term: string) => filterQuickSearch(entries, term).map((item) => item.label);
    expect(labels('google drive')).toEqual(expect.arrayContaining(['Google Drive của tôi', 'Thêm lối tắt Drive', 'Kết nối Google Drive']));
    expect(labels('loi tat')).toContain('Thêm lối tắt Drive');
    expect(labels('ket noi google')).toContain('Kết nối Google Drive');
    expect(labels('google drive cua toi')[0]).toBe('Google Drive của tôi');
    // Chưa gõ gì thì không đổ mục con ra.
    expect(labels('')).toEqual(['Hồ sơ & Tài liệu']);
  });
});
